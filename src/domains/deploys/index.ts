// The contract of the domain (#824): what the other domains and the apps may
// take from it, and from which file. They import that file, never this one:
// an index that loads the whole domain would tie the domains in cycles.
// test/structure.test.ts fails on an import that this list doesn't have.

export { autoDeploy } from './auto.js';
export { recordFoundReleases } from './deploy.js';
export { followDeploys } from './follow.js';
export { deployRoutes } from './routes.js';
export { claimNotice, getDeploy, listDeploys } from './store.js';
export { patternProblem } from './tag-pattern.js';
export type { DeployRecord } from './types.js';
