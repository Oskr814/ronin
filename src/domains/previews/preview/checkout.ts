import type { PrHead } from '@platform/github/github.js';
import { asAgent } from '@platform/agents/agent-user.js';
import { workshopClone } from '@platform/agents/workshop.js';
import { fetchPrHead } from '@platform/git/worktree.js';
import { host } from '@platform/host/host.js';

// A preview runs from its PR's workshop (#898, part 4): the clone ronin
// develops the PR in, its dependencies already installed, brought to the
// branch on origin when no run is working in it. The commit it's at is the
// preview's: behind the PR's head while a run works, which the sweep
// catches up with once the run pushes.
export async function previewCheckout(prNumber: number, pr: Pick<PrHead, 'headRefName' | 'headRefOid'>): Promise<{ dir: string; sha: string; moved: boolean }> {
  // The shared repo has the PR's head, for the manifest and the diffs.
  await fetchPrHead(prNumber, pr.headRefOid);
  const { dir, user, fresh } = await workshopClone(pr.headRefName, `preview #${prNumber}`);
  const { stdout } = await host().exec('git', ['rev-parse', 'HEAD'], asAgent(user, { cwd: dir }));

  return { dir, sha: stdout.trim(), moved: fresh };
}
