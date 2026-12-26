import { config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import { listUsers, normalizeEmail, normalizeLogin } from './accounts.js';
import { giveAccount } from './dashboard-accounts.js';
import { envAdmins, loadTeam } from './team.js';
import type { Send } from './types.js';

// The first administrator's account (#1390), made when the server starts:
// the first of DASHBOARD_ADMINS, with DASHBOARD_ADMIN_EMAIL. Only while
// nobody enters the dashboard with an account: from then on accounts are
// given, and taken away, in Ajustes → Usuarios, and .env doesn't bring one
// back. Their link lasts 24 hours: a start after that, still without a
// password, sends another; one before it sends nothing.
//
// The link goes by email, and to the log only when the email didn't go out:
// it's the only way in.
export async function inviteFirstAdmin(opts: { dashboardUrl?: string; send?: Send } = {}, now = Date.now()): Promise<boolean> {
  const email = normalizeEmail(config.dashboard.adminEmail);
  const login = normalizeLogin(envAdmins()[0] ?? '');
  if (!email) return false;
  if (!login) {
    log.error('tablero: DASHBOARD_ADMIN_EMAIL necesita que DASHBOARD_ADMINS diga de quién es');
    return false;
  }

  const accounts = (await listUsers()).filter((u) => u.login);
  const theirs = accounts.length === 1 && accounts[0].login === login && accounts[0].email === email ? accounts[0] : null;
  if (accounts.length && !theirs) return false;
  if (theirs && (theirs.passwordHash || theirs.disabled || (theirs.link && Date.parse(theirs.link.expiresAt) > now))) return false;

  const { sent, url } = await giveAccount('.env', login, { email }, opts);
  await loadTeam();
  if (url && !sent) log.info(`tablero: el enlace para que ${login} cree su contraseña (vale 24 horas, una sola vez): ${url}`);

  return true;
}
