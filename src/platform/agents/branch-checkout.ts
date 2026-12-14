import { removeWorktree, worktreeDirFor } from '../git/worktree.js';
import { host } from '../host/host.js';
import { removeBranchWorkshop } from './workshop.js';

// The checkout a run on one of ronin's own branches left (#996): its
// workshop, where it runs with agent users (runAgentTask), or its worktree,
// where it doesn't. For the branches that never get a PR (a plan, a spike),
// which no merge cleans up. Each directory's name comes from the one place
// that builds it (workshopDirFor, worktreeDirFor), never rebuilt here.
export async function removeBranchCheckout(branch: string): Promise<void> {
  await removeBranchWorkshop(branch);

  if (await host().fs.exists(worktreeDirFor(branch))) await removeWorktree(branch);
}
