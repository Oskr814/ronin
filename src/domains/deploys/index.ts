// The contract of the domain (#824): what the other domains and the apps may
// take from it, and from which file. They import that file, never this one:
// an index that loads the whole domain would tie the domains in cycles.
// test/structure.test.ts fails on an import that this list doesn't have.

export { autoDeploy } from './auto.js';
export { followDeploys } from './follow.js';
export { IMAGE_TYPES } from './novedades/media.js';
export { getUpdate, updateMediaDir } from './novedades/store.js';
export { canSeeRelease, changesFor, unreadUpdates } from './novedades/view.js';
export { updatesToWrite, writeUpdate } from './novedades/write.js';
export { deployRoutes } from './routes.js';
export type { DeployRecord } from './types.js';
export { followedDeploys, hasUnrecorded, type FollowedDeploy } from './watched.js';
