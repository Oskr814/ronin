// The contract of the domain (#824): what the other domains and the apps may
// take from it, and from which file. They import that file, never this one:
// an index that loads the whole domain would tie the domains in cycles.
// test/structure.test.ts fails on an import that this list doesn't have.

export { closeChangesOfClosed, ensureCompanion, keepCompanion, keepWantedChanges } from './companion/launch.js';
export {
  ChangeRefused,
  MAX_CHANGE_REQUEST,
  askChange,
  askChangeAction,
  changeRefusal,
  finishChange,
  listChanges,
  pendingChanges,
} from './companion/changes-store.js';
export { changeUnderWay, failChatChanges, fateOfChanges, startChatChange, unsentChatChanges } from './companion/chat-changes.js';
export { BUILD_COMMANDS, commitAsked, markChanges, settleChanges } from './companion/commit.js';
export { changeReply, hookText } from './companion/prompts.js';
export {
  MAX_PR_QUESTION,
  MAX_PR_QUOTE,
  askPrQuestion,
  deleteThread,
  listPrQuestions,
  prQuestion,
  resolveThread,
  stampCompanion,
  threadOpener,
} from './companion/store.js';
export type { Asked, ChangeActionKind, ChangeAsked, ChangesView, PrChange, PrQuestion, SendHow } from './companion/types.js';
export { setReviewStatus } from './code.js';
export { findPrsNeedingReview } from './external.js';
export { ownPrGeneralComments } from './general.js';
export { runInternalReview } from './internal.js';
export { latestPresentation, requestPresentation } from './present/store.js';
export { presentOwnPr } from './present/own.js';
export type { Category, Finding, FindingKind, Presentation, PresentationRow, PresentedFile, Suggested } from './present/types.js';
export { reviewTask } from './prompts.js';
export { runExternalReview } from './publish.js';
export type { ReviewCandidate, TrustedFixCandidate } from './types.js';
export { sweepOldPresentations } from './present/cleanup.js';
