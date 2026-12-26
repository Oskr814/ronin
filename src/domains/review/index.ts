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
export { MAX_PR_QUOTE, listPrQuestions, stampCompanion } from './companion/store.js';
export type { ChangeActionKind, ChangesView, PrChange, PrQuestion, SendHow } from './companion/types.js';
export { sweepAsks } from './asks/read.js';
export { readAsks, type AsksRead } from './asks/store.js';
export { setReviewStatus } from './code.js';
export { findPrsNeedingReview } from './external.js';
export { ownPrGeneralComments } from './general.js';
export { recordStagedReview, REVIEWING_STAGED, reviewStaged, runInternalReview } from './internal.js';
export { followUp, getFinding, hasUnfixed, listFindings, reanchor, reopenFinding, resolveFinding } from './findings/store.js';
export type { NewFinding } from './findings/store.js';
export { lineTextIn } from './findings/anchor.js';
export { answersOf, markAnswer, marksOfConversation, talkedAbout, type AnswerMark } from './findings/answers.js';
export { parseLight } from './present/light.js';
export { lastAnalyzed, lastAskedInChat, latestPresentation, requestPresentation, tellChatToo, waitingAnalyses } from './present/store.js';
export { commitsAfter } from './present/follow-up.js';
export { presentOwnPr } from './present/own.js';
export { keepStagedFindings, keepStagedPresentation, presentStaged } from './present/staged.js';
export type { Presentation, PresentationRow } from './present/types.js';
export type { FindingAnswer, FindingKind, StoredFinding } from './findings/types.js';
export { gravity } from './findings/types.js';
export { reviewTask } from './prompts.js';
export { analyzeAsked, reviewExternal } from './analyze.js';
export type { FindingConfidence, FindingSeverity, ReviewCandidate, TrustedFixCandidate } from './types.js';
export { sweepOldPresentations } from './present/cleanup.js';
