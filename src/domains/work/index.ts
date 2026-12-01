// The contract of the domain (#824): what the other domains and the apps may
// take from it, and from which file. They import that file, never this one:
// an index that loads the whole domain would tie the domains in cycles.
// test/structure.test.ts fails on an import that this list doesn't have.

export { openBlock, openBlocksOf, resolveBlock, resolveDueBlocks } from './blocks.js';
export { recordEvent } from './events.js';
export { InvalidMoveError, isClosedWork } from './states.js';
export type { BlockedThing, EventContext, Querier } from './types.js';
export { moveChange, moveTask, moveWork, settleProgress } from './work.js';
