// The contract of the domain (#824): what the other domains and the apps may
// take from it, and from which file. They import that file, never this one:
// an index that loads the whole domain would tie the domains in cycles.
// test/structure.test.ts fails on an import that this list doesn't have.

export { appDown, appRerun, appStateDir, appUp, checkoutAgent, ensureAppWorktree, isAgentCheckout, removeAppCheckout, stepLabel } from './app.js';
export { loginAllUsers, renderHtmlToPng } from './browser.js';
export { evidenceUrl, publishEvidence } from './evidence-store.js';
export { readEvidence } from './evidence.js';
export {
  APP_MANIFEST_FILE,
  appsTouched,
  loadAppDefinition,
  parseAppManifest,
  publicPortsIn,
  publicUrl,
  publicizeTemplate,
  repoAppPaths,
  repoApps,
  stepsToRerun,
} from './manifest.js';
export { ensureCleanCheckout, loginIn, mcpServer, originsOf } from './run-browser.js';
export { appStack, runServices } from './services.js';
export type { AppDefinition, AppSession, AppStep, AppUser, EvidenceFile, TemplateContext } from './types.js';
