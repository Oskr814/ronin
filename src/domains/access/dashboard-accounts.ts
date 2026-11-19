import { config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import { sendMail, type Mail } from '@platform/notify/notifier.js';
import { DomainError } from '@platform/errors.js';
import {
  AccountError,
  createUser,
  findUserByEmail,
  findUserByLogin,
  isEmail,
  issueLink,
  listUsers,
  normalizeEmail,
  normalizeLogin,
  setEmail,
  setLogin,
  updateUser as updateAccount,
  type LinkKind,
  type PortalUser,
} from '@domains/portal/accounts.js';
import { readTeam, withTeam } from './team.js';
import { forgetAccount } from './account-cache.js';

// The dashboard's own accounts (#617): ronin's accounts (portal/accounts.ts),
// the same the portal uses, with the login each one enters the dashboard as.
// Nobody signs up: an admin gives a person of the team an account from
// Ajustes → Usuarios (or, the first time, `pnpm accounts invite`), and the
// person sets their password from the link that comes by email.
//
// Whoever entered with GitHub before keeps their GitHub login as their
// login: the team, the admins and what the dashboard says who did stay as
// they were. Their account is the portal's when the email is the same
// (linkByEmail, when the server starts); else an admin gives it by hand.

export class DashboardAccountError extends DomainError {}

export type Send = (mail: Mail, fromName: string) => Promise<void>;

const FROM_NAME = 'ronin';

const esc = (value: string) => value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

// Where the link to set the password opens: the dashboard's page for it.
export const passwordUrl = (dashboardUrl: string, token: string) => `${dashboardUrl}/contrasena?token=${encodeURIComponent(token)}`;

export function dashboardLinkMail(user: PortalUser, kind: LinkKind, url: string, dashboardUrl: string): Mail {
  const first = user.name.split(/\s+/)[0] || user.name;
  const lines =
    kind === 'invite'
      ? [
          `Hola ${first},`,
          `Te dieron una cuenta en el tablero de ronin. Entras con tu correo, ${user.email}, y la contraseña que crees con este enlace.`,
          'El enlace vence en 24 horas.',
        ]
      : [
          `Hola ${first},`,
          'Pediste cambiar tu contraseña de ronin. Usa este enlace; vence en 24 horas.',
          'Si no fuiste tú, ignora este correo: tu contraseña sigue igual.',
        ];
  const label = kind === 'invite' ? 'Crear mi contraseña' : 'Cambiar mi contraseña';
  return {
    to: user.email,
    subject: kind === 'invite' ? 'Tu cuenta en el tablero de ronin' : 'Cambiar tu contraseña de ronin',
    text: `${lines.join('\n\n')}\n\n${url}`,
    html: `<div style="font-family:system-ui,-apple-system,'Segoe UI',sans-serif;max-width:560px;color:#1C2236;font-size:15px;line-height:1.5">
${lines.map((p) => `<p style="margin:0 0 12px">${esc(p)}</p>`).join('\n')}
<p style="margin:18px 0"><a href="${esc(url)}" style="background:#1C2236;color:#ffffff;padding:10px 16px;border-radius:6px;text-decoration:none;font-weight:600;display:inline-block">${label}</a></p>
<p style="margin:18px 0 0;color:#686F82;font-size:12.5px;border-top:1px solid #D9DCE1;padding-top:10px">ronin · ${esc(dashboardUrl.replace(/^https?:\/\//, ''))}</p>
</div>`,
  };
}

// A new link for the account, by email. Says whether it went out, and the
// link: shown to the admin when the email failed (or there's no mail), so
// they can pass it on another way.
export async function sendDashboardLink(
  user: PortalUser,
  kind: LinkKind,
  opts: { dashboardUrl?: string; send?: Send } = {},
): Promise<{ sent: boolean; url: string }> {
  const dashboardUrl = opts.dashboardUrl ?? config.dashboard.url;
  const { user: fresh, token } = await issueLink(user.id, kind);
  const url = passwordUrl(dashboardUrl, token);
  try {
    await (opts.send ?? sendMail)(dashboardLinkMail(fresh, kind, url, dashboardUrl), FROM_NAME);
    log.info(`tablero: enlace de ${kind === 'invite' ? 'invitación' : 'contraseña'} enviado a ${fresh.email}`);
    return { sent: true, url };
  } catch (error) {
    log.error(`tablero: no se pudo enviar el enlace a ${fresh.email}`, error);
    return { sent: false, url };
  }
}

export interface AccountOf {
  email: string;
  hasPassword: boolean;
  disabled: boolean;
  link?: { kind: LinkKind; expiresAt: string };
}

export const accountView = (user: PortalUser): AccountOf => ({
  email: user.email,
  hasPassword: Boolean(user.passwordHash),
  disabled: user.disabled,
  ...(user.link ? { link: { kind: user.link.kind, expiresAt: user.link.expiresAt } } : {}),
});

// Each login's account, for Ajustes → Usuarios.
export async function accountsByLogin(): Promise<Map<string, PortalUser>> {
  return new Map((await listUsers()).flatMap((u) => (u.login ? [[u.login, u] as const] : [])));
}

// Gives a person of the team their account: the one with that email if
// there's one (a portal account: they're the same from now on), else a new
// one; then the link to set the password, unless it has one already and
// the admin didn't ask for a new one. The person goes into the team too.
export async function giveAccount(
  admin: string,
  login: string,
  body: { email?: unknown; name?: unknown },
  opts: { dashboardUrl?: string; send?: Send } = {},
): Promise<{ account: AccountOf; sent: boolean; url?: string }> {
  // `url`: the link, unless the account had its password already.
  const who = normalizeLogin(login);
  const email = typeof body.email === 'string' ? normalizeEmail(body.email) : '';
  if (!isEmail(email)) throw new DashboardAccountError('Ese correo no es válido.');
  try {
    const mine = await findUserByLogin(who);
    if (mine && mine.email !== email) throw new DashboardAccountError(`${who} ya tiene su cuenta, con ${mine.email}: para cambiarla, quítasela primero.`);
    const found = mine ?? (await findUserByEmail(email));
    const team = await readTeam();
    const name = (typeof body.name === 'string' && body.name.trim()) || team.people[who]?.name || who;
    const user = found ? await setLogin(found.id, who) : await createUser({ email, name, grants: [], createdBy: admin, login: who });
    forgetAccount(user.id);
    await withTeam((t) => {
      const member = t.people[who] ?? { addedBy: admin, addedAt: new Date().toISOString() };
      // One email per person (#663): their account's.
      t.people[who] = { ...member, email: user.email, ...(member.name ? {} : { name }) };
    });
    log.info(`tablero: ${admin} le dio a ${who} la cuenta de ${user.email}${found ? ' (ya existía)' : ''}`);
    if (user.passwordHash) return { account: accountView(user), sent: false };
    const { sent, url } = await sendDashboardLink(user, 'invite', opts);
    const fresh = (await findUserByLogin(who)) ?? user;
    return { account: accountView(fresh), sent, url };
  } catch (error) {
    if (error instanceof AccountError) throw new DashboardAccountError(error.message);
    throw error;
  }
}

// A new link for the person's account: to create the password if they
// never did, else to change it.
export async function resendAccountLink(login: string, opts: { dashboardUrl?: string; send?: Send } = {}) {
  const user = await findUserByLogin(login);
  if (!user) throw new DashboardAccountError(`${login} no tiene cuenta todavía.`, { status: 404 });
  if (user.disabled) throw new DashboardAccountError('La cuenta está desactivada.');
  const { sent, url } = await sendDashboardLink(user, user.passwordHash ? 'reset' : 'invite', opts);
  return { account: accountView((await findUserByLogin(login)) ?? user), sent, url };
}

// The account no longer enters as that person (it stays for the portal).
export async function takeAccount(login: string): Promise<void> {
  const user = await findUserByLogin(login);
  if (!user) return;
  await setLogin(user.id, null);
  forgetAccount(user.id);
}

// When the server starts: each person of the team with a known email and
// no account yet gets the account with that email, when there's one
// without a login (the portal's). The rest an admin gives by hand.
export async function linkByEmail(): Promise<string[]> {
  const team = await readTeam();
  const users = await listUsers();
  const taken = new Set(users.flatMap((u) => (u.login ? [u.login] : [])));
  const linked: string[] = [];
  for (const [login, member] of Object.entries(team.people)) {
    if (taken.has(login) || !member.email) continue;
    const match = users.find((u) => !u.login && u.email === normalizeEmail(member.email!));
    if (!match) continue;
    try {
      await setLogin(match.id, login);
    } catch (error) {
      log.error(`tablero: no se pudo unir la cuenta de ${login}`, error);
      continue;
    }
    match.login = login;
    linked.push(login);
  }
  if (linked.length) log.info(`tablero: unidas por correo las cuentas de ${linked.join(', ')}`);
  return linked;
}

// One email and one name per person (#663). The email is their account's:
// the one they enter with and get ronin's emails at, changed only by an
// admin (Ajustes → Usuarios), and never the admin's own.
export async function changeAccountEmail(login: string, email: string): Promise<boolean> {
  const account = await findUserByLogin(login);
  if (!account) return false;
  try {
    await setEmail(account.id, email);
  } catch (error) {
    if (error instanceof AccountError) throw new DashboardAccountError(error.message);
    throw error;
  }
  forgetAccount(account.id);
  return true;
}

export async function renameAccount(login: string, name: string): Promise<void> {
  const account = await findUserByLogin(login);
  if (!account || !name.trim() || account.name === name.trim()) return;
  await updateAccount(account.id, { name: name.trim() });
  forgetAccount(account.id);
}

// At the start (#663): each person of the team with an account gets its
// email, and the account their name (or they the account's, without one).
export async function alignWithAccounts(): Promise<string[]> {
  const accounts = (await listUsers()).filter((u) => u.login);
  const aligned: string[] = [];
  const names: Array<[string, string]> = [];
  await withTeam((team) => {
    for (const account of accounts) {
      const member = team.people[account.login!];
      if (!member) continue;
      const before = JSON.stringify(member);
      if (member.email !== account.email) member.email = account.email;
      if (!member.name && account.name && account.name !== account.login) member.name = account.name;
      else if (member.name && member.name !== account.name) names.push([account.id, member.name]);
      if (JSON.stringify(member) !== before) aligned.push(account.login!);
    }
  });
  for (const [id, name] of names)
    await updateAccount(id, { name }).catch((error) => log.error(`tablero: no se pudo poner el nombre de la cuenta ${id}`, error));
  if (aligned.length) log.info(`equipo: el correo y el nombre de ${aligned.join(', ')}, los de su cuenta`);
  return aligned;
}
