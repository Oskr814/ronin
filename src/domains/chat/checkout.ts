import { join } from 'node:path';
import { config } from '@platform/config/config.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { agentUsersOn, asAgent, checkoutLease, releaseCheckout, type AgentUser } from '@platform/agents/agent-user.js';
import { openWorkshop, refreshWorkshop, touchWorkshop } from '@platform/agents/workshop.js';
import { leasedCloneAt, resolveCloneRef } from '@platform/git/agent-clones.js';
import { host } from '@platform/host/host.js';
import { withResourceLock } from '@platform/locks/locks.js';
import { cloneDirFor } from './paths.js';
import type { Conversation } from './types.js';

// The code a session of the chat reads (#1079). With an open branch, its
// workshop's clone, the one ronin works in, without taking it: a run may be
// changing it meanwhile. Without one, a clone of the conversation's own on
// the repo's base, the same for everyone who writes in it.

export interface ChatCheckout {
  dir: string;
  user: AgentUser | null;
  // It's the branch's workshop: the one a turn in Cambiar changes (#1079).
  workshop: boolean;
  // The code up to date with origin, if a while went by: whether it moved.
  refresh(): Promise<boolean>;
  // Still in use: the tick's sweep leaves it alone.
  touch(): Promise<void>;
}

const REFRESH_MS = 60_000;

export const baseBranch = (): string => (activeRepo().worktreeBaseRef ?? config.worktreeBaseRef).replace(/^origin\//, '');

export async function readyCheckout(conversation: Conversation, branch: string | null): Promise<ChatCheckout> {
  const purpose = `chat ${conversation.id}`;
  const ref = `origin/${branch ?? baseBranch()}`;
  if (branch !== null && agentUsersOn()) {
    const { dir, user } = await openWorkshop(branch, purpose);

    return {
      dir,
      user,
      workshop: true,
      refresh: refresher(dir, user, ref, () => refreshWorkshop(dir, branch, purpose)),
      touch: () => touchWorkshop(dir),
    };
  }

  const dir = cloneDirFor(conversation.id);
  let user: AgentUser | null = null;
  await whileCloneMoves(conversation.id, 'wait', async () => {
    user = await ownClone(dir, ref, purpose);
  });

  return {
    dir,
    user,
    workshop: false,
    refresh: refresher(dir, user, ref, () => whileCloneMoves(conversation.id, 'wait', () => moveTo(dir, user, ref))),
    touch: async () => {},
  };
}

// Two people's sessions of a conversation share its clone: one at a time makes it, moves it or takes it away.
export const whileCloneMoves = (conversation: string, mode: 'wait' | 'skip', fn: () => Promise<void>) =>
  withResourceLock(`chat-clone-${conversation}`, mode, fn);

const fetchOrigin = () => host().exec('git', ['fetch', '--quiet', 'origin'], { cwd: activeRepo().productRepoPath });

const gitIn =
  (dir: string, user: AgentUser | null) =>
  (args: string[]): Promise<{ stdout: string; stderr: string }> =>
    host().exec('git', args, user ? asAgent(user, { cwd: dir }) : { cwd: dir });

async function ownClone(dir: string, ref: string, purpose: string): Promise<AgentUser | null> {
  await fetchOrigin();
  const made = await host().fs.exists(join(dir, '.git'));
  const user = made ? await checkoutLease(dir) : null;
  if (made && (user || !agentUsersOn())) {
    await moveTo(dir, user, ref);

    return user;
  }

  // One without its user (cut halfway) isn't trusted: it goes.
  await removeClone(dir);
  await host().fs.mkdir(activeRepo().worktreeBasePath, { recursive: true });
  if (agentUsersOn()) return leasedCloneAt(dir, ref, purpose);
  // Without agents' users (a runner installed by hand), a worktree of ronin's own.
  await host().exec('git', ['worktree', 'add', '--detach', dir, ref], { cwd: activeRepo().productRepoPath });

  return null;
}

async function moveTo(dir: string, user: AgentUser | null, ref: string): Promise<void> {
  const git = gitIn(dir, user);
  const repo = activeRepo().productRepoPath;
  // A worktree of ronin's own already has the shared repo's refs.
  if (user) await git(['fetch', '--quiet', '--no-tags', repo, '+refs/remotes/origin/*:refs/remotes/origin/*']);
  await git(['checkout', '--quiet', '--force', '--detach', await resolveCloneRef(git, ref, repo)]);
}

export async function removeClone(dir: string): Promise<void> {
  await releaseCheckout(dir);
  await host().fs.rm(dir, { recursive: true, force: true });
  // A worktree of ronin's own leaves its entry in the repo.
  await host()
    .exec('git', ['worktree', 'prune'], { cwd: activeRepo().productRepoPath })
    .catch(() => {});
}

function refresher(dir: string, user: AgentUser | null, ref: string, move: () => Promise<unknown>): () => Promise<boolean> {
  let at = Date.now();
  const head = async () => (await gitIn(dir, user)(['rev-parse', 'HEAD'])).stdout.trim();

  return async () => {
    if (Date.now() - at < REFRESH_MS) return false;
    at = Date.now();

    await fetchOrigin();
    const wanted = (await host().exec('git', ['rev-parse', '--verify', `refs/remotes/${ref}`], { cwd: activeRepo().productRepoPath })).stdout.trim();
    const before = await head();
    if (before === wanted) return false;
    await move();

    return (await head()) !== before;
  };
}
