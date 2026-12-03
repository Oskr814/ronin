// The contract of the domain (#824): what the other domains and the apps may
// take from it, and from which file. They import that file, never this one:
// an index that loads the whole domain would tie the domains in cycles.
// test/structure.test.ts fails on an import that this list doesn't have.

export { applyAutoMergeCommand, setAutoMerge, sweepAutoMerge, sweepOwnApproved } from './auto-merge.js';
export { launchConflictsWorker } from './conflicts.js';
export { commandTask } from './prompts.js';
export { findIssueCommands, findWorkExplores } from './spike.js';
export type { AutoMergeAction, ExploreCandidate, PrototypeCandidate, SpecCandidate, SpikeCandidate } from './types.js';
