// The dashboard's shell (#65): what it has open, the routes, and what reads
// the API for the sidebar and an item's page. Each part lives in state/, by
// section; this re-exports them, for the rest of the dashboard to import
// from here.

export {
  SNAPSHOT_EVERY_MS,
  DETAIL_EVERY_MS,
  XPL_PAGE_EVERY_MS,
  XPL_EVERY_MS,
  queryClient,
  SNAPSHOT_KEY,
  detailKey,
  runsKey,
  commandsKey,
  originKey,
  runKey,
  EXPLORATIONS_KEY,
  S,
  saveScope,
  subscribe,
  getVersion,
  changed,
  MINUTE,
} from './state/store.js';
export { toggleFolded } from './state/folded.js';
export { toggleRail, railKey, undoRailKey } from './state/rail.js';
export type { Item, MetricsTab, Page, NewIssue, ReadRun, ItemViewMode } from './state/store.js';
export { Unauthorized, LINK_ENTRY, api, showLogin } from './state/api.js';
export {
  canDo,
  repoColor,
  repoShort,
  itemOf,
  itemById,
  knowItem,
  TRACKER_KEY,
  trackerItemId,
  trackerOfRepo,
  trackerKeyOf,
  readTracker,
  safeRepo,
  md,
  linearRepos,
  projectColor,
  inScope,
  detailOf,
  itemCommands,
  itemRuns,
  viewOf,
  docOf,
  wordsOfRepo,
  capabilitiesOfRepo,
  withPagePreview,
} from './state/items.js';
export type { TrackerIssue, TrackerQueue } from './state/items.js';
export { movePr, reviewed, unreviewed } from './state/review.js';
export { toast, toggleKeysHelp, openNewIssue, closeNewIssue, sendNewIssue, openExploreNow, closeExploreNow } from './state/overlays.js';
export { xplRows, xplList, xplCounts, xplToDecide, xplOfItem, itemPath, itemUrl, readExplorations, loadExplorations, explored } from './state/explorations.js';
export {
  chooseFilter,
  toHome,
  goHome,
  back,
  openExplorations,
  openExploration,
  openRequests,
  openRequest,
  openProject,
  openDeploys,
  openMetrics,
  openMeetings,
  openMeeting,
  AJ_SECTIONS,
  openSettings,
  closeTab,
  togglePin,
  openSlice,
  openSliceOf,
  select,
} from './state/navigation.js';
export {
  detailQuery,
  runsQuery,
  runQuery,
  follow,
  loadDetail,
  loadRuns,
  showRun,
  showRuns,
  showDoc,
  showFicha,
  reread,
  readSnapshot,
  refresh,
} from './state/reading.js';
export { isSlowLook, watchFocus } from './state/look.js';
export { closeWhole, openWhole, wholeOf, wholeUrl, type Whole } from './state/whole.js';
export { openPortalPath, currentItemId, itemFromPath, followPath, boot, logout } from './state/routes.js';
