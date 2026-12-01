import { activeRepo } from '@platform/agents/repo-context.js';
import { agentUsersOn, asAgent, checkoutLease, type AgentUser } from '@platform/agents/agent-user.js';
import { fetchPrHead, leasedCloneAt } from '@platform/git/worktree.js';
import { host } from '@platform/host/host.js';
import { isAgentCheckout as isAgentClone, removeAppCheckout } from '@domains/product-app/runtime.js';
import { previewDirFor } from './dirs.js';

async function isLiveWorktree(dir: string): Promise<boolean> {
  if (!(await host().fs.exists(dir))) return false;
  return host()
    .exec('git', ['rev-parse', '--is-inside-work-tree'], { cwd: dir })
    .then(
      ({ stdout }) => stdout.trim() === 'true',
      () => false,
    );
}

// In the image, the preview's checkout is a clone of a user of its own
// (#257), leased for as long as the checkout lives: the app's code runs as
// that user, and the preview's agents too, sealed. ronin runs no git in it
// — what it needs about the PR's commits it asks the shared repo — and
// moving it to another commit is that user's git. Outside the image (no
// agent users), ronin's own worktree, as before.
// The checkout at `sha`, as is: what a run on it changed in the code goes.
// The ignored files (node_modules) stay.
export async function resetCheckout(dir: string, sha: string, user: AgentUser | null, clean = false): Promise<void> {
  // What the app's containers wrote in the agent's clone is root's: back to
  // the agent, or its git can't move or clean it.
  if (user) await host().exec('chown', ['-R', `${user.uid}:${user.gid}`, dir]);
  const git = (args: string[]) => host().exec('git', args, user ? asAgent(user, { cwd: dir }) : { cwd: dir });
  await git(['checkout', '--detach', '--force', sha]);
  if (clean) await git(['clean', '-fd']);
}

// Detached at the PR's head SHA, fetched through refs/pull/<n>/head like an
// external review's worktree. A live one is reused (its node_modules make a
// second /preview much faster) and moved to the new head — unless it is
// ronin's worktree and there are agent users now, or a clone no lease has:
// it goes, and a new clone takes its place.
export async function ensurePreviewWorktree(prNumber: number, sha: string): Promise<string> {
  const dir = previewDirFor(prNumber);
  const repo = activeRepo().productRepoPath;
  const agents = agentUsersOn();
  await fetchPrHead(prNumber, sha);
  const user = agents && (await isAgentClone(dir)) ? await checkoutLease(dir) : null;
  if (user || (!agents && (await isLiveWorktree(dir)))) {
    await resetCheckout(dir, sha, user);
    return dir;
  }
  if (await host().fs.exists(dir)) await removeAppCheckout(dir, 'ensurePreviewWorktree');
  await host().fs.mkdir(activeRepo().worktreeBasePath, { recursive: true });
  if (agents) {
    await leasedCloneAt(dir, sha, `preview pull request #${prNumber}`);
    return dir;
  }
  await host().exec('git', ['worktree', 'add', '--detach', dir, sha], { cwd: repo });
  return dir;
}
