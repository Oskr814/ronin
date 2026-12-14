import { commitIdentity } from '@platform/integrations/registry/identities.js';
import { join } from 'node:path';
import { activeRepo } from '../agents/repo-context.js';
import { host } from '../host/host.js';
import { asAgent, leaseAgentUser, releaseAgentUser, type AgentLease, type AgentUser } from '../agents/agent-user.js';
import { fetchPrHead } from './product-git.js';

// A run as the agent's user (#257, agent-user.ts) gets a clone of its own
// instead of a worktree of the shared repo, owned by that user. A worktree
// would write its commits into the shared repo's .git, whose config and
// hooks root then runs with; the clone shares the repo's objects read-only
// (--shared) and keeps its own. From here on ronin never runs git as root
// inside it: the agent controls its config. Its origin is GitHub, fetched
// with the agent's read token. A PR's branch has its workshop
// (agents/workshop.ts), which keeps its clone between runs.

// The head of someone else's PR, by SHA (see ensureExternalReviewWorktree),
// in a clone of the agent's user: a review that runs the PR's code runs it
// as that user, in a checkout of its own.
export function agentPrCloneDirFor(prNumber: number): string {
  return join(activeRepo().worktreeBasePath, `agent-external-pr-${prNumber}`);
}

export async function ensureAgentPrClone(prNumber: number, headSha: string, user: AgentUser, dir = agentPrCloneDirFor(prNumber)): Promise<string> {
  await fetchPrHead(prNumber, headSha);
  return agentCloneAt(dir, headSha, user);
}

// A clone of the agent's user at `ref`, in `dir`: what the helpers above
// make, for a caller that names its own directory (resolve-conflicts).
export async function agentCloneAt(dir: string, ref: string, user: AgentUser): Promise<string> {
  const repo = activeRepo().productRepoPath;
  await host().fs.rm(dir, { recursive: true, force: true });
  await host().fs.mkdir(dir, { recursive: true });
  await host().exec('chown', [`${user.uid}:${user.gid}`, dir]);
  // Nothing for its group, which every run of the repo has (agent-user.ts):
  // another run can't open it. The rest can read it, as root's worktrees:
  // the app's containers, which mount it with users of their own.
  await host().exec('chmod', ['705', dir]);

  // The shared repo is root's: the agent's user marks it safe in its own
  // global config (agent-user.ts). --shared reads every object of it, so a
  // SHA only it has (a PR head, a previous review's) is there too.
  const git = (args: string[]) => host().exec('git', args, asAgent(user, { cwd: dir }));
  await git(['clone', '--quiet', '--shared', '--no-checkout', repo, '.']);
  await git(['fetch', '--quiet', '--no-tags', repo, '+refs/remotes/origin/*:refs/remotes/origin/*']);
  await git(['remote', 'set-url', 'origin', `https://github.com/${activeRepo().productRepo}.git`]);
  await git(['config', 'credential.https://github.com.helper', '!gh auth git-credential']);
  for (const key of ['user.name', 'user.email']) {
    const value = (
      await host()
        .exec('git', ['config', key], { cwd: repo })
        .catch(() => ({ stdout: '' }))
    ).stdout.trim();
    if (value) await git(['config', key, value]);
  }
  // With a GitHub App, its workspace's or the default one (#610, #688): the commits go as its bot.
  const bot = commitIdentity(activeRepo().productRepo);
  if (bot) {
    await git(['config', 'user.name', bot.name]);
    await git(['config', 'user.email', bot.email]);
  }
  await git(['checkout', '--quiet', '--detach', await resolveCloneRef(git, ref, repo)]);

  return dir;
}

type Git = (args: string[]) => Promise<{ stdout: string; stderr: string }>;

// The commit `ref` names in a clone (a SHA, origin/main), to check it out by
// SHA. `git checkout --detach origin/main` takes a name the clone doesn't
// have for a path, and fails with «--detach does not take a path argument»:
// it says nothing of what's missing. A remote branch the clone lacks is
// fetched from the shared repo, which may have it as its own branch (a repo
// with no origin of its own, or that only has it under refs/heads).
export async function resolveCloneRef(git: Git, ref: string, repo: string): Promise<string> {
  const found = await commitOf(git, ref);
  if (found) return found;

  const branch = ref.replace(/^(refs\/remotes\/)?origin\//, '');
  if (branch !== ref) {
    await git(['fetch', '--quiet', '--no-tags', repo, `+refs/heads/${branch}:refs/remotes/origin/${branch}`]).catch(() => {});
    const fetched = await commitOf(git, ref);
    if (fetched) return fetched;
  }

  throw new Error(
    `No se encontró ${ref} en el clone del agente ni en el repositorio ${repo}: falta traer esa rama (git fetch origin) o la rama base del repositorio está mal configurada.`,
  );
}

async function commitOf(git: Git, ref: string): Promise<string | null> {
  return git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).then(
    ({ stdout }) => stdout.trim() || null,
    () => null,
  );
}

// A clone at `ref`, in `dir`, of a user of its own for as long as the
// checkout lives (a preview's, an app's, a conflict's): its lease, released
// with the checkout (releaseCheckout), or here if the clone fails.
export async function leasedCloneAt(dir: string, ref: string, purpose: string): Promise<AgentLease> {
  const lease = (await leaseAgentUser(purpose, { checkout: dir }))!;
  try {
    await agentCloneAt(dir, ref, lease);
    return lease;
  } catch (error) {
    await host()
      .fs.rm(dir, { recursive: true, force: true })
      .catch(() => {});
    await releaseAgentUser(lease).catch(() => {});
    throw error;
  }
}

export async function removeAgentPrClone(prNumber: number, dir = agentPrCloneDirFor(prNumber)): Promise<void> {
  await host().fs.rm(dir, { recursive: true, force: true });
}
