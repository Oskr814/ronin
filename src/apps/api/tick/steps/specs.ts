// The plan of a spec, and where an approved spec's files are: in ronin's
// specs git (#1141), or, for one approved before it, linked from its work's
// issue (specPathsOf), in the product repo.
import { sliceTask, type SpecText } from '@domains/develop/slices/prompts.js';
import type { TaskIssue } from '@domains/develop/slices/types.js';
import { planBranch } from '@domains/model/stack.js';
import { issueResource, tryLockResource, unlockResource } from '@platform/locks/locks.js';
import { runAgentTask } from '@platform/agents/agent-task.js';
import { removeBranchCheckout } from '@platform/agents/branch-checkout.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { githubWeb } from '@platform/integrations/github/web.js';

// The plan of a spec: leaves the work's tasks (its tasks.set action).
// Its worktree never has a PR (see stack.ts's planBranch), so unlike every
// other task type it never goes through the merge-time cleanup in
// planIssue — cleaned up here, right after, whatever the outcome.
// Held while the plan runs: its worktree has no PR, and the tick's
// sweepOrphanedWorktrees would otherwise take it from under it when an
// event handler is the one running this.
export async function runPlan(issue: TaskIssue, specPaths: string[], specFiles?: SpecText[]): Promise<void> {
  const locked = await tryLockResource(issueResource(issue.branch));
  try {
    await runAgentTask(sliceTask({ type: 'plan', issue, specPaths, ...(specFiles?.length ? { specFiles } : {}) }));
  } finally {
    await removeBranchCheckout(planBranch(issue.branch));
    if (locked) await unlockResource(issueResource(issue.branch));
  }
}

// The spec files the issue of a spec approved before #1141 links to: what
// its plan reads when it runs again. Exported for direct unit testing.
export function specPathsOf(body: string): string[] {
  const blob = githubWeb(`${activeRepo().productRepo}/blob/`);
  // [text](url), or [text](<url>) as Linear saves it.
  const paths = [...body.matchAll(/\]\(<?(https?:\/\/[^)\s>]+)>?\)/g)]
    .map(([, url]) => url!)
    .filter((url) => url.toLowerCase().startsWith(blob.toLowerCase()))
    .map((url) => url.slice(blob.length).split('/').slice(1).join('/'))
    .filter(Boolean);
  return [...new Set(paths)];
}
