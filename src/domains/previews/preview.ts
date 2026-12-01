// `/preview [app]` on a PR: ronin brings the app up from the PR's head, with
// its seeds (and the base's ronin.app.json unless the PR changes it), in a worktree of its own, and publishes it on the tailnet with
// `tailscale serve` so whoever asked can try it from their own machine. In
// personal mode (#596), on the dev's own 127.0.0.1 instead, through
// local-publisher.ts. It
// lives until the PR merges or closes (sweepPreviews, on the tick that
// event wakes up), until `/preview stop`, or until PREVIEW_TTL_MINUTES after
// it came up. See docs/DESIGN.md §12.
//
// The parts live in preview/: dirs.ts (its directory, its worker and its
// lock), publish.ts (tailscale or this machine), state.ts (what a preview
// up leaves recorded), manifest.ts (which manifest and which app),
// checkout.ts, data.ts (the data to try the PR with), start.ts (up and
// down), update.ts (moving to a new commit), sweep.ts and replies.ts.
export { acquirePreviewLock, launchPreviewWorker, previewDirFor, previewPrFromDirName, previewWorkerBusy, releasePreviewLock } from './preview/dirs.js';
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
export { listPreviewStates, pausePreviewTtl, pointPreviewAt, previewOrigin, publishedPreviewPorts, readPreviewOf } from './preview/state.js';
export type { PreviewData, PreviewPublication, PreviewResult, PreviewState, PreviewUser } from './types.js';
export { chooseManifest, previewPorts, resolvePreviewArgs, undeclaredAppFolders } from './preview/manifest.js';
export { parseDataDecision, parsePreviewData } from './preview/data.js';
export { startPreview, stopPreview } from './preview/start.js';
export { planInPlaceUpdate, updatePreview } from './preview/update.js';
export type { PreviewUpdate } from './types.js';
export { launchPreviewUpdates, stopLeftoverPreviews, sweepPreviews } from './preview/sweep.js';
export {
  describeTtl,
  renderPreviewExpired,
  renderPreviewFailed,
  renderPreviewReady,
  renderPreviewStarting,
  renderPreviewUpdated,
  renderPreviewUpdateFailed,
  untouchedAppNote,
} from './preview/replies.js';
