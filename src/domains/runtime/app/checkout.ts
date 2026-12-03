import { join } from 'node:path';
import { activeRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { leasedCloneAt, removeWorktreeDir } from '@platform/git/worktree.js';
import { agentUsersOn, asAgent, checkoutLease, releaseCheckout, type AgentUser } from '@platform/agents/agent-user.js';
import { host } from '@platform/host/host.js';
import { appDown } from './lifecycle.js';
import { removeAppState } from './state.js';

// Whether `dir` is a clone of the agent's user (worktree.ts's agentCloneAt,
// #257) rather than ronin's worktree: a clone has its .git as a directory.
export function isAgentCheckout(dir: string): Promise<boolean> {
  return host().fs.exists(join(dir, '.git', 'HEAD'));
}

// The user `dir` belongs to, when it is an agent's clone (its lease,
// agent-user.ts); null for ronin's worktree. A clone no lease has is
// nobody's to trust — one from before leases, or one whose user went — and
// nothing runs in it: whoever needs it makes it again.
export async function checkoutAgent(dir: string): Promise<AgentUser | null> {
  if (!(await isAgentCheckout(dir))) return null;
  const lease = await checkoutLease(dir);
  if (!lease) throw new Error(`${dir} es un clone de agente sin usuario: no corro nada en él`);
  return lease;
}

// git in `dir`, as whoever it belongs to: the agent's user for its clone —
// ronin never runs its own git there — or ronin.
export async function checkoutGit(dir: string, args: string[], opts: { maxBuffer?: number } = {}): Promise<string> {
  const user = await checkoutAgent(dir);
  const { stdout } = await host().exec('git', args, user ? asAgent(user, { cwd: dir, ...opts }) : { cwd: dir, ...opts });
  return stdout;
}

// A checkout an app ran from, gone: the agent's, and then the state kept
// next to it (removeAppState) and its user (releaseCheckout), or ronin's
// worktree.
export async function removeAppCheckout(dir: string, label: string): Promise<void> {
  if (await isAgentCheckout(dir)) {
    await host().fs.rm(dir, { recursive: true, force: true });
    await removeAppState(dir);
  } else {
    await removeWorktreeDir(dir, label);
  }
  await releaseCheckout(dir);
}

// The checkout an app runs from when nothing else provides one (the CLI,
// exploration): detached at the base branch, refreshed each time. Its
// directory name doesn't match sweepOrphanedWorktrees's ronin-<n>-…
// pattern, so the sweep never touches it. In the image, a clone of a user
// of its own (#257), moved by that user's git and kept between runs, like
// the worktree, for its node_modules: an exploration edits the code with
// the app running. ronin's worktree, or a clone no lease has, goes.
export function appWorktreeDirFor(appName: string): string {
  return join(activeRepo().worktreeBasePath, `app-${appName}`);
}

export async function ensureAppWorktree(appName: string, ref = activeRepo().worktreeBaseRef ?? config.worktreeBaseRef): Promise<string> {
  const dir = appWorktreeDirFor(appName);
  const repo = activeRepo().productRepoPath;
  await host().exec('git', ['fetch', 'origin'], { cwd: repo });
  if (agentUsersOn()) {
    const sha = (await host().exec('git', ['rev-parse', `${ref}^{commit}`], { cwd: repo })).stdout.trim();
    const user = (await isAgentCheckout(dir)) ? await checkoutLease(dir) : null;
    if (user) {
      await appDown(dir);
      // What the app's containers wrote in it is root's: back to the agent,
      // or its git can't clean it.
      await host().exec('chown', ['-R', `${user.uid}:${user.gid}`, dir]);
      const git = (args: string[]) => host().exec('git', args, asAgent(user, { cwd: dir }));
      await git(['checkout', '--detach', '--force', sha]);
      await git(['clean', '-fd']);
      return dir;
    }
    if (await host().fs.exists(dir)) {
      await appDown(dir);
      await removeAppCheckout(dir, 'ensureAppWorktree');
    }
    await host().fs.mkdir(activeRepo().worktreeBasePath, { recursive: true });
    await leasedCloneAt(dir, sha, `app ${appName}`);
    return dir;
  }
  const isLive =
    (await host().fs.exists(dir)) &&
    (await host()
      .exec('git', ['rev-parse', '--is-inside-work-tree'], { cwd: dir })
      .then(
        ({ stdout }) => stdout.trim() === 'true',
        () => false,
      ));
  if (isLive) {
    await appDown(dir);
    await host().exec('git', ['checkout', '--detach', '--force', ref], { cwd: dir });
  } else {
    await host().fs.mkdir(activeRepo().worktreeBasePath, { recursive: true });
    await host().exec('git', ['worktree', 'add', '--detach', dir, ref], { cwd: repo });
  }
  return dir;
}
