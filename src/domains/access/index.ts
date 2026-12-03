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
export { accountsByLogin, alignWithAccounts, giveAccount, linkByEmail, renameAccount, resendAccountLink, sendDashboardLink } from './dashboard-accounts.js';
export { connectGithub, connectedGithubToken, disconnectGithub, myAccounts } from './my-accounts.js';
export { burnPasswordCheck, hashPassword, passwordProblem, verifyPassword } from './password.js';
export { portalCookie, readPortalSession, sealPortalSession } from './session.js';
export { applyTeam, can, loadTeam, readTeam, teamAccess, teamAdmins, touchSeen, withTeam } from './team.js';
export type { Access, DashboardEnv, LinkKind, MailTopic, Member, PortalGrant, PortalUser, Send, Session, UserFields, WorkspaceRef } from './types.js';
export {
  addUser,
  giveUserAccount,
  notificationsOf,
  removeUser,
  sendUserLink,
  takeUserAccount,
  updateTeamDefaults,
  updateTeamUser,
  userView,
  usersView,
} from './users.js';
export { PERM_REFUSAL, refusal, visibleRepos, visibleRuns } from './visible.js';
export { setRepoRole, setWorkspaceDefault, setWorkspaceRole, workspaceAccessView } from './workspace-access.js';
export { NO_SCOPE, forgetWorkspaces, scopeRequest } from './workspace-scope.js';
