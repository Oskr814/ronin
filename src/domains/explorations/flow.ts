// Exploration's moving parts glued to GitHub — docs/DESIGN.md §11.7:
// - exploreAndPublish: one run of one app, committed to the open
//   exploration PR's branch (or a new one), with that PR opened or
//   refreshed, and an issue right away for every bug of the app.
// - explorationPrJobs: what each tick does with the open exploration PR —
//   apply the reviewers' comments on findings (reject, edit, redo an after
//   image, open a follow-up issue), and once approved mark its findings
//   approved, open their issues and merge it.
// - the worker: a run can take an hour, so it never runs inside a tick
//   (ticks are single-flight: everything else would wait). The tick starts
//   it as a separate process with its own lock — see launchExploreWorker.
//
// Each part lives in its own module; this file only re-exports them.

export { explorationDay, exploreAndPublish, issueFocus, issueRequest, renderRunReply } from './publish.js';
export type { PublishedRun } from './types.js';
export { approveCommitChange, developCommitChange, feedbackCommitChange, idList, redoCommitChange, runCommitChange } from './commit-changes.js';
export type { FeedbackChange } from './types.js';
export { developRequest } from './comments.js';
export { renderRejectedIssueClose } from './feedback.js';
export type { RedoItem } from './types.js';
export { renderOriginReply } from './approve.js';
export { developNow } from './develop.js';
export { explorationPrs, processExplorationPr, redoAndPublish } from './pr-jobs.js';
export { acquireExploreLock, exploreWorkerBusy, launchExploreWorker, reactToTrigger, releaseExploreLock, triggerAsker } from './worker-launch.js';
export type { ExploreWorkerRequest } from './types.js';
