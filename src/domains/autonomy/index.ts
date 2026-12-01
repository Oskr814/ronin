// The contract of the domain (#824): what the other domains and the apps may
// take from it, and from which file. They import that file, never this one:
// an index that loads the whole domain would tie the domains in cycles.
// test/structure.test.ts fails on an import that this list doesn't have.

export { gateOf } from './gate.js';
export { IMPROVE_EVERY_MS, ProposalError, decideProposal, listProposals, runImprove } from './improve.js';
export {
  CEILING,
  LEVELS,
  LEVEL_NAME,
  LevelError,
  TACIT_HOURS,
  autonomyDb,
  goesAlone,
  levelOf,
  listLevels,
  lowerLevel,
  setLevel,
  setTacitHours,
  tacitWindowOf,
} from './levels.js';
export { listOutcomes, noteMergedChange } from './outcomes.js';
export { readinessByRepo, titlesOf } from './readiness.js';
export type { ReviewLevel } from './types.js';
export { computeAutonomy } from './view.js';
