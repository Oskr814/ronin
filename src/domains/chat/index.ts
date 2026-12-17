// The contract of the domain (#824): what the other domains and the apps may
// take from it, and from which file. They import that file, never this one.
// test/structure.test.ts fails on an import that this list doesn't have.

export type { ItemPlace } from './types.js';
