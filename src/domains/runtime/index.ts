// The contract of the domain (#824): what the other domains and the apps may
// take from it, and from which file. They import that file, never this one:
// an index that loads the whole domain would tie the domains in cycles.
// test/structure.test.ts fails on an import that this list doesn't have.

export { appPathOf, designGuide } from './design-guide.js';
export { runOnApp, runningApp } from './app-run.js';
export { takeAppTurn, withAppTurn, type AppTurn } from './budget.js';
export { parseTeamNotes } from './team-notes.js';
export {
  VAR_NAME,
  appDown,
  appPause,
  appRerun,
  appStateDir,
  appUp,
  checkoutAgent,
  crashedServices,
  ensureAppWorktree,
  filledByRonin,
  isAgentCheckout,
  maskVars,
  pruneSnapshots,
  removeAppCheckout,
  reservedVar,
  restartCode,
  serviceLogs,
  startService,
  stepLabel,
  stepTimingsOf,
  stepsToResume,
  type AppVars,
  type CrashedService,
} from './app.js';
export { checkInBrowser, type BrowserFindings } from './browser-check.js';
export { loginAllUsers, renderHtmlToPng } from './browser.js';
export { EVIDENCE_BRANCH, evidenceUrl, publishEvidence } from './evidence-store.js';
export { readEvidence } from './evidence.js';
export { confineSteps } from './confine.js';
export { RONIN_AUTHOR, adoptRepoManifest, revertTo, saveManifestVersion, withVersion } from './manifest-store.js';
export type { AppManifest } from './manifest.js';
export {
  APP_MANIFEST_FILE,
  appsTouched,
  loadAppDefinition,
  manifestAt,
  manifestIn,
  parseAppManifest,
  composeEnvTemplates,
  publicPortsIn,
  publicUrl,
  publicizeTemplate,
  repoAppPaths,
  repoApps,
  repoOwnManifest,
  stepsToRerun,
  storedManifest,
} from './manifest.js';
export {
  MAX_VARS,
  changePreviewVars,
  dropPreviewVars,
  listPreviewVars,
  previewVarsOf,
  readPreviewVars,
  sweepPreviewVars,
  type PreviewVar,
  type VarsChange,
} from './preview-vars.js';
export { PrototypeDeclined, distinctPairs, makePrototype } from './prototype.js';
export { seedEntries, type TreeEntry } from './seed-files.js';
export { ensureCleanCheckout, loginIn, mcpServer, originsOf } from './run-browser.js';
export { appStack, runServices } from './services.js';
export { composeServices } from './compose-services.js';
export type {
  AppDefinition,
  AppRun,
  AppSession,
  AppStep,
  AppUser,
  EvidenceFile,
  PrototypeBrowser,
  PrototypeDraft,
  PrototypeTaskBase,
  StepTiming,
  TeamNotes,
  TemplateContext,
} from './types.js';
