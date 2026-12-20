// `/preview [app]` on a PR: ronin brings the app up from the PR's head, with
// its seeds (and the base's ronin.app.json unless the PR changes it), in the
// PR's workshop (#898), and publishes it on the tailnet with
// `tailscale serve` so whoever asked can try it from their own machine. In
// personal mode (#596), on the dev's own 127.0.0.1 instead, through
// local-publisher.ts. It
// lives until the PR merges or closes (sweepPreviews, on the tick that
// event wakes up) or until `/preview stop`; previewTtlMinutes after it came
// up, or when the limits need its place (limits.ts), it's paused with its
// data kept, and /preview brings it back. See docs/DESIGN.md §12.
//
// The parts live in preview/: dirs.ts (its worker and its lock), publish.ts
// (tailscale or this machine), state.ts (pr_previews), limits.ts and room.ts
// (how many are up), manifest.ts (which manifest and which app),
// checkout.ts (the workshop), data.ts (the data to try the PR with),
// adjust.ts (what's asked of it while it's up),
// start.ts (up, paused and down), update.ts (moving to a new commit, and
// back from a pause), sweep.ts and replies.ts.
export { acquirePreviewLock, launchPreviewWorker, previewPrFromDirName, previewWorkerBusy, releasePreviewLock, waitPreviewLock } from './preview/dirs.js';
export type { PreviewWorkerRequest } from './types.js';
export {
  LOCAL_PREVIEW_HOST,
  LOCAL_PUBLISH_TIMEOUT_MS,
  previewTailscaleArgs,
  servePort,
  tailnetHost,
  unservePort,
  waitForLocalPublish,
} from './preview/publish.js';
export { keepPreviewUp, listPreviewStates, pausePreviewTtl, pointPreviewAt, previewOrigin, publishedPreviewPorts, readPreviewOf } from './preview/state.js';
export type { PreviewData, PreviewPublication, PreviewResult, PreviewState, PreviewUser } from './types.js';
export { chooseManifest, previewPorts, resolvePreviewArgs, undeclaredAppFolders } from './preview/manifest.js';
export { parseDataDecision, parsePreviewData } from './preview/data.js';
export { pausePreview, startPreview, stopPreview } from './preview/start.js';
export { planInPlaceUpdate, reloadPreviewVars, resumePreview, updatePreview } from './preview/update.js';
export { adjustPreviewData, alreadyUp } from './preview/adjust.js';
export type { PreviewUpdate } from './types.js';
export { launchPreviewUpdates, stopLeftoverPreviews, sweepPreviews } from './preview/sweep.js';
export {
  describeTtl,
  renderDataAdjusted,
  renderPreviewAlreadyUp,
  renderPreviewData,
  renderPreviewPaused,
  missingVarsIn,
  renderPreviewFailed,
  renderPreviewReady,
  renderPreviewStarting,
  renderPreviewUpdated,
  renderPreviewUpdateFailed,
  renderPreviewVarsFailed,
  untouchedAppNote,
} from './preview/replies.js';
