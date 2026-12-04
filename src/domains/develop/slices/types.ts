import type { BranchId, WorkTarget } from '@domains/model/types.js';

// The types of the domain that more than one of its files uses, or that
// other domains use (#824). The ones a single file uses stay in it.

// The work a task is for (#501, B6a): the number of its GitHub issue in
// the repo (null on another tracker), how the model names it, the id of its
// branches and the key people call it by (ENG-12, owner/repo#552).
export interface TaskIssue {
  number: number | null;
  target: WorkTarget;
  branch: BranchId;
  key: string;
  // Its work's id in the model, for the run's record (B6b).
  workId?: string;
}
