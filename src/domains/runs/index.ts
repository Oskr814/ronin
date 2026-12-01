// The contract of the domain (#824): what the other domains and the apps may
// take from it, and from which file. They import that file, never this one:
// an index that loads the whole domain would tie the domains in cycles.
// test/structure.test.ts fails on an import that this list doesn't have.

export { HISTORY_DAYS, hostLoad, itemKey, listRuns, readQueue, readRunLines, readTickInfo, runPath, slotsInUse, workRunKey } from './data.js';
export type { RunState, RunSummary } from './data.js';
export { evidenceRoutes, runsRoutes } from './routes.js';
