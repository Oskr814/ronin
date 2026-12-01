// The contract of the domain (#824): what the other domains and the apps may
// take from it, and from which file. They import that file, never this one:
// an index that loads the whole domain would tie the domains in cycles.
// test/structure.test.ts fails on an import that this list doesn't have.

export { githubTaskIssue, sliceTask } from './prompts.js';
export { extractTitle, fetchOriginMain, readSpecFile } from './spec-content.js';
export { answerSpecCandidate, answerWorkSpecs } from './spec-flow.js';
export { findSpecRevisionCandidates, processSpecRevision } from './spec-revise.js';
export {
  branchIdOf,
  issueFromSliceBranch,
  issueFromSpecBranch,
  planBranch,
  prsForIssue,
  sliceIndexFromBranch,
  specBranch,
  spikeBranch,
  toStackedPrs,
  workBranchOf,
} from './stack.js';
export type { BranchId, StackedPr, TaskIssue } from './types.js';
