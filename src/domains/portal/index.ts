// The contract of the domain (#824): what the other domains and the apps may
// take from it, and from which file. They import that file, never this one:
// an index that loads the whole domain would tie the domains in cycles.
// test/structure.test.ts fails on an import that this list doesn't have.

export {
  AccountError,
  createUser,
  findUserByEmail,
  findUserByLogin,
  getUser,
  isEmail,
  isLogin,
  issueLink,
  listUsers,
  mailPrefs,
  normalizeEmail,
  normalizeLogin,
  recordLogin,
  redeemLink,
  setEmail,
  setLogin,
  updateUser,
  userForLink,
} from './accounts.js';
export { PrototypeDeclined, makePrototype, releasePrototypeLock, waitForPrototypeLock } from './app-run.js';
export { isOpen, requestRow, withTeamPr } from './board.js';
export { expirePortalRequests } from './expire.js';
export { dropCloseNote, followPortalIssues, noteClosing, requestBehind } from './follow.js';
export { clientIp, missingPortalConfig } from './http.js';
export { sweepPortalRequests } from './launch.js';
export { PORTAL_FROM_NAME, updateMail, updateUrl } from './mail.js';
export { teamTo } from './notify.js';
export { burnPasswordCheck, hashPassword, passwordProblem, verifyPassword } from './password.js';
export { knowledgeLine, runningApp } from './prompts.js';
export { distinctPairs } from './prototype.js';
export { RateLimit } from './rate-limit.js';
export { addEvent, errorLine, listRequests, noteEvent, updateRequest } from './requests.js';
export { portalAdminRoutes, requestsRoutes } from './routes-dashboard.js';
export { portalRoutes } from './routes.js';
export type { PortalApi } from './routes.js';
export type {
  LinkKind,
  PortalApp,
  PortalConfig,
  PortalDeps,
  PortalRequest,
  PortalUser,
  PrototypeDraft,
  PrototypeTaskBase,
  RequestEvent,
  RunningApp,
} from './types.js';
