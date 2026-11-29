import { commitIdentity } from '@platform/integrations/registry/identities.js';
import { basename, join } from 'node:path';
import { activeRepo } from '../agents/repo-context.js';
import { host } from '../host/host.js';
import { asAgent, leaseAgentUser, releaseAgentUser, type AgentLease, type AgentUser } from '../agents/agent-user.js';
import { fetchPrHead } from './product-git.js';
import { worktreeDirFor } from './worktree-dirs.js';

// A run as the agent's user (#257, agent-user.ts) on a PR's branch: a
// clone of its own instead of a worktree of the shared repo, owned by that
// user. A worktree would write its commits into the shared repo's .git,
// whose config and hooks root then runs with; the clone shares the repo's
// objects read-only (--shared) and keeps its own. From here on ronin never
// runs git as root inside it: the agent controls its config. Its origin is
// GitHub, fetched with the agent's read token.
export function agentCloneDirFor(branch: string): string {
  return join(activeRepo().worktreeBasePath, `agent-${basename(worktreeDirFor(branch))}`);
}

export async function ensureAgentClone(branch: string, user: AgentUser): Promise<string> {
  await host().exec('git', ['fetch', 'origin'], { cwd: activeRepo().productRepoPath });
  return agentCloneAt(agentCloneDirFor(branch), `origin/${branch}`, user);
}

// A branch of ronin's own work (a slice, a spec), as ensureWorktree makes
// it but in a clone of the agent's user: the branch as origin has it when it
// exists there — never a new one of the same name, which a later push would
// put over it — and otherwise new, from baseRef.
export async function ensureAgentBranchClone(branch: string, baseRef: string, user: AgentUser): Promise<string> {
  const repo = activeRepo().productRepoPath;
  await host().exec('git', ['fetch', 'origin'], { cwd: repo });
  const onOrigin = await host()
    .exec('git', ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`], { cwd: repo })
    .then(
      () => true,
      () => false,
    );
  const base = baseRef.startsWith('origin/') ? baseRef : `origin/${baseRef}`;
  const dir = await agentCloneAt(agentCloneDirFor(branch), onOrigin ? `origin/${branch}` : base, user);
  await host().exec('git', ['checkout', '--quiet', '-B', branch], asAgent(user, { cwd: dir }));
  return dir;
}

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
  await git(['checkout', '--quiet', '--detach', ref]);
  return dir;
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

export async function removeAgentClone(branch: string): Promise<void> {
  await host().fs.rm(agentCloneDirFor(branch), { recursive: true, force: true });
}

export async function removeAgentPrClone(prNumber: number, dir = agentPrCloneDirFor(prNumber)): Promise<void> {
  await host().fs.rm(dir, { recursive: true, force: true });
}
