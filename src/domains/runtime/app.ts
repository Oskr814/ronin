// Brings an app of the product repo up in a checkout, from its
// ronin.app.json — see docs/DESIGN.md §11.2. The parts live in runtime/:
// env.ts (the env, the compose project and its config), state.ts (what an
// app up leaves recorded), steps.ts (each step of the manifest),
// lifecycle.ts (up, rerun, attach, down), health.ts (its services that went
// down), snapshot.ts (the copy of a
// preview's data) and checkout.ts (the checkout an app runs from).
export { appEnv, appProjectName, rewriteComposeConfig } from './app/env.js';
export { hasVars, maskVars, filledByRonin, reservedVar, VAR_NAME, type AppVars } from './app/vars.js';
export { APP_STATE_DIR, appStateDir, removeAppState } from './app/state.js';
export type { AppSession, AppUpOptions, StepTiming } from './types.js';
export { stepLabel, waitForUrl } from './app/steps.js';
export { stepTimingsOf } from './app/timings.js';
export { appCompose, appDown, appPause, appRerun, appUp, attachApp, stepsToResume } from './app/lifecycle.js';
export { crashedServices, restartCode, serviceLogs, startService, type CrashedService } from './app/health.js';
export { pruneSnapshots } from './app/snapshot.js';
export { appWorktreeDirFor, checkoutAgent, checkoutGit, ensureAppWorktree, isAgentCheckout, removeAppCheckout } from './app/checkout.js';
