import type { WorkTarget } from '@domains/model/types.js';
import type { Comment, PullRequestStatus } from '@platform/github/github.js';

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

export interface SpecRevisionCandidate {
  prNumber: number;
  // The issue it came from: a GitHub issue's number, or a work's key in lowercase (#501, B7c).
  issue: BranchId;
  mentions: Comment[];
}

// A work's branches are named after its key (#501, plan B, step B1): the
// part of `ronin/<id>/…` that says whose they are. On GitHub Issues the key
// is owner/repo#552 and the id its number, as always (`ronin/552/…`); on
// another tracker, its key in lowercase (ENG-12 → `ronin/eng-12/…`).
export type BranchId = number | string;

export interface StackedPr extends PullRequestStatus {
  sliceIndex: number;
}
