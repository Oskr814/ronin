// The contract of the domain (#824): what the other domains and the apps may
// take from it, and from which file. They import that file, never this one:
// an index that loads the whole domain would tie the domains in cycles.
// test/structure.test.ts fails on an import that this list doesn't have.

export { setAutoMerge, sweepAutoMerge, sweepOwnApproved } from './auto-merge.js';
export { launchConflictsWorker } from './conflicts.js';
export { HELP_FOOTER_MARKER, withHelpFooter } from './help.js';
export {
  answerPrMentions,
  commentOrders,
  findUnprocessedMentions,
  isFixCommentsCommand,
  mentionsHandle,
  trustedFixCommands,
  trustedThreadMentions,
} from './mentions.js';
export { commandTask } from './prompts.js';
export { launchPrototypeWorker } from './prototype.js';
export { eventsRoutes } from './routes.js';
export { findIssueCommands, findWorkExplores } from './spike.js';
export type { ExploreCandidate, PrototypeCandidate, SpecCandidate, SpikeCandidate } from './types.js';
