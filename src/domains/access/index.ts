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
export { askerSession, entersToAsk, isAskerSession } from './askers.js';
export { accountsByLogin, alignWithAccounts, giveAccount, linkByEmail, resendAccountLink, sendDashboardLink } from './dashboard-accounts.js';
export { inviteFirstAdmin } from './first-admin.js';
export { connectedGithubToken } from './my-accounts.js';
export { burnPasswordCheck, hashPassword, PasswordBusyError, passwordProblem, verifyPassword } from './password.js';
export { profileOf } from './profile.js';
export { accessRoutes } from './routes.js';
export { portalCookie, readPortalSession, sealPortalSession } from './session.js';
export { can, loadTeam, readTeam, teamAccess, touchSeen } from './team.js';
export type { Access, DashboardEnv, LinkKind, MailTopic, PortalGrant, PortalUser, Send, Session, UserFields, WorkspaceRef } from './types.js';
export { readMember, withMember } from './team-store.js';
export { notificationsOf } from './users.js';
export { PERM_REFUSAL, refusal, visibleRepos, visibleRuns } from './visible.js';
export { NO_SCOPE, forgetWorkspaces, scopeRequest } from './workspace-scope.js';
