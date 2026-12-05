// The contract of the domain (#824): what the other domains and the apps may
// take from it, and from which file. They import that file, never this one:
// an index that loads the whole domain would tie the domains in cycles.
// test/structure.test.ts fails on an import that this list doesn't have.

export { setAutoMerge, sweepAutoMerge, sweepOwnApproved } from './auto-merge.js';
export { changeAutonomyStep, settleShadowOnMerge } from './autonomy/changes.js';
export { gateOf } from './autonomy/gate.js';
export { IMPROVE_EVERY_MS, ProposalError, decideProposal, listProposals, runImprove } from './autonomy/improve.js';
export { LEVEL_NAME, autonomyDb, goesAlone, levelOf, lowerLevel, tacitWindowOf } from './autonomy/levels.js';
export { listOutcomes, noteMergedChange } from './autonomy/outcomes.js';
export { readinessByRepo, titlesOf } from './autonomy/readiness.js';
export { autonomyRoutes } from './autonomy/routes.js';
export { computeAutonomy } from './autonomy/view.js';
export { launchConflictsWorker } from './conflicts.js';
export { describeAction } from './planner/decide.js';
export { execute } from './planner/execute.js';
export { planWork } from './planner/planner.js';
export { failureOf } from './planner/snapshot.js';
export type { BlockReason, Effects, Failure, PlannerDeps } from './planner/types.js';
export { commandTask } from './prompts.js';
export { githubTaskIssue, sliceTask } from './slices/prompts.js';
export type { TaskIssue } from './slices/types.js';
export { findIssueCommands, findWorkExplores } from './spike.js';
export type { ExploreCandidate, PrototypeCandidate, SpecCandidate, SpikeCandidate } from './types.js';
