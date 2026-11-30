// The contract of the domain (#824): what the other domains and the apps may
// take from it, and from which file. They import that file, never this one:
// an index that loads the whole domain would tie the domains in cycles.
// test/structure.test.ts fails on an import that this list doesn't have.

export { describeAction } from './decide.js';
export { execute } from './execute.js';
export { planWork } from './planner.js';
export { failureOf } from './snapshot.js';
export type { BlockReason, Effects, Failure, PlannerDeps } from './types.js';
