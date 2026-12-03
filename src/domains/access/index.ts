// The contract of the domain (#824): what the other domains and the apps may
// take from it, and from which file. They import that file, never this one:
// an index that loads the whole domain would tie the domains in cycles.
// test/structure.test.ts fails on an import that this list doesn't have.

export { sees } from './access.js';
export { accountOf, forgetAccount } from './account-cache.js';
export {
  AccountError,
  adminView,
  createUser,
  findUserByEmail,
  getUser,
  isLogin,
  issueLink,
  listUsers,
  mailPrefs,
  markUpdatesSeen,
  normalizeEmail,
  recordLogin,
  redeemLink,
  setMailPrefs,
  updateUser,
  userForLink,
} from './accounts.js';
export {
  DashboardAccountError,
  accountView,
  accountsByLogin,
  alignWithAccounts,
  changeAccountEmail,
  giveAccount,
  linkByEmail,
  renameAccount,
  resendAccountLink,
  sendDashboardLink,
  takeAccount,
} from './dashboard-accounts.js';
export { burnPasswordCheck, hashPassword, passwordProblem, verifyPassword } from './password.js';
export { connectGithub, connectedGithubToken, disconnectGithub, myAccounts } from './my-accounts.js';
export {
  applyTeam,
  can,
  entryModeOf,
  envAdmins,
  isAdmin,
  isRole,
  isSetName,
  loadTeam,
  readTeam,
  repoRoleOf,
  roleIn,
  teamAccess,
  teamAdmins,
  touchSeen,
  withTeam,
  workspaceDefault,
} from './team.js';
export { portalCookie, readPortalSession, sealPortalSession } from './session.js';
export type { Role } from './team.js';
export type {
  Access,
  AccountOf,
  DashboardEnv,
  LinkKind,
  MailTopic,
  Member,
  PortalGrant,
  PortalUser,
  RepoGrant,
  Send,
  Session,
  TeamFile,
  UserFields,
} from './types.js';
export { PERM_REFUSAL, refusal, visibleRepos, visibleRuns } from './visible.js';
export { NO_SCOPE, forgetWorkspaces, scopeRequest } from './workspace-scope.js';
