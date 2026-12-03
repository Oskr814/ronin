import { config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { recordChange, SettingsError } from '@platform/config/settings-store.js';
import { eventsOf } from '@platform/notify/notifications.js';
import { applyTeam, entryModeOf, envAdmins, isAdmin, isSetName, readTeam, withTeam } from './team.js';
import type { Member, TeamFile, AccountOf } from '@domains/access/types.js';
import { githubFetch } from '@platform/github/rest.js';
import {
  accountsByLogin,
  accountView,
  changeAccountEmail,
  DashboardAccountError,
  giveAccount,
  renameAccount,
  resendAccountLink,
  takeAccount,
} from './dashboard-accounts.js';
import { isLogin } from '@domains/access/accounts.js';
import { rolesByWorkspace } from './workspace-access.js';
import type { WorkspaceRef } from '@domains/access/types.js';

// Ajustes → Usuarios (#174, stage 2), admins only:
//   GET  /api/settings/users                 the team, who gets in, and each one's role in each workspace
//   GET  /api/settings/users/<login>         one of them, with their role in each workspace (#713)
//   POST /api/settings/users                 { login, role, email? }: adds someone, with their account if there's an email
//   POST /api/settings/users/<login>         { role? | name? | email? }
// What each one does in a workspace is in its Acceso (access/workspace-access.ts).
//   POST /api/settings/users/<login>/remove  takes them off the list, and their account off the dashboard
//   POST /api/settings/users/<login>/account { email }: their account of ronin (#617), and the link to set its password
//   POST /api/settings/users/<login>/account/link    a new link
//   POST /api/settings/users/<login>/account/remove  the account no longer enters as them
//   POST /api/settings/team                   { entrada?, porDefecto? }
//
// Every change goes to the Registro and is applied to who gets in right away
// (applyTeam).

const GITHUB_TTL_MS = 10 * 60_000;
const SET_NAME = { todo: 'Todo', reuniones: 'Reuniones y pedidos', lectura: 'Solo lectura' };

const githubGet = (path: string) => githubFetch(`/${path}`, { token: config.githubToken });

// What GitHub gives the login on the repo (admin, maintain, write, triage,
// read), asked with ronin's token; null without access. Cached a few
// minutes: the page lists everyone.
const roles = new Map<string, { at: number; role: string | null }>();
export async function githubRole(repo: string, login: string, now = Date.now()): Promise<string | null> {
  const key = `${repo}:${login}`;
  const cached = roles.get(key);
  if (cached && now - cached.at < GITHUB_TTL_MS) return cached.role;
  const response = await githubGet(`repos/${repo}/collaborators/${login}/permission`);
  let role: string | null = null;
  if (response.ok) {
    const body = (await response.json()) as { permission?: string; role_name?: string };
    role = body.role_name ?? body.permission ?? null;
    if (role === 'none') role = null;
  } else if (response.status !== 404) throw new Error(`GitHub respondió ${response.status} al leer el permiso de ${login} en ${repo}`);
  roles.set(key, { at: now, role });
  return role;
}

function row(team: TeamFile, login: string, account?: AccountOf) {
  const m = team.people[login] ?? {};
  return {
    login,
    account: account ?? null,
    ...(m.name ? { name: m.name } : {}),
    ...(m.email ? { email: m.email } : {}),
    role: isAdmin(team, login) ? 'admin' : 'member',
    envAdmin: envAdmins().includes(login),
    ...(m.lastSeenAt ? { lastSeenAt: m.lastSeenAt } : {}),
    ...(m.addedBy ? { addedBy: m.addedBy } : {}),
  };
}

export async function usersView(workspaces: WorkspaceRef[]): Promise<unknown> {
  const team = await readTeam();
  const logins = [...new Set([...envAdmins(), ...Object.keys(team.people)])].sort();
  const accounts = await accountsByLogin();
  const people = logins.map((login) => {
    const account = accounts.get(login);
    return { ...row(team, login, account && accountView(account)), workspaces: rolesByWorkspace(team, login, workspaces) };
  });
  return {
    entrada: entryModeOf(team),
    entradaSet: team.entrada !== undefined,
    porDefecto: team.porDefecto ?? 'todo',
    envAllowed: (process.env.DASHBOARD_ALLOWED_USERS ?? '')
      .split(',')
      .map((u) => u.trim().toLowerCase())
      .filter(Boolean),
    people,
  };
}

export async function userView(login: string, entries: RepoEntry[], workspaces: WorkspaceRef[]): Promise<unknown | null> {
  const team = await readTeam();
  if (!team.people[login] && !envAdmins().includes(login)) return null;
  const account = (await accountsByLogin()).get(login);
  return {
    ...row(team, login, account && accountView(account)),
    ...(team.people[login]?.linear ? { linear: team.people[login].linear } : {}),
    entrada: entryModeOf(team),
    // Theirs to choose; an admin only sees them.
    notificaciones: notificationsOf(team.people[login], entries),
    workspaces: rolesByWorkspace(team, login, workspaces),
  };
}

// Each repo the person sees, with the emails they get from it: what they
// chose, or the defaults (platform/notify/notifications.ts).
export function notificationsOf(member: Member | undefined, entries: RepoEntry[]) {
  return entries.map((entry) => ({
    repo: entry.productRepo,
    events: eventsOf(member ?? {}, entry.productRepo, entry),
    chosen: Boolean(member?.notify?.[entry.productRepo]),
    deploy: Boolean(entry.deploy),
  }));
}

const normalized = (login: unknown) => (typeof login === 'string' ? login.trim().replace(/^@/, '').toLowerCase() : '');

// POST /api/settings/users: someone new to the team, with their role, and
// their account of ronin (#617) when the admin gives the email.
export async function addUser(admin: string, body: Record<string, unknown>): Promise<unknown> {
  const login = normalized(body.login);
  if (!isLogin(login)) throw new SettingsError('El usuario solo puede tener letras, números, puntos, guiones y guiones bajos.');
  const role = body.role === 'admin' ? 'admin' : 'member';
  const added = await withTeam((team) => {
    if (team.people[login] || envAdmins().includes(login)) return false;
    team.people[login] = { role, addedBy: admin, addedAt: new Date().toISOString() };
    applyTeam(team);
    return true;
  });
  if (!added) throw new SettingsError(`@${login} ya está en la lista.`, { status: 409 });
  await recordChange({ login: admin, what: `Usuarios · @${login}`, from: '—', to: role === 'admin' ? 'agregado como administrador' : 'agregado como miembro' });
  log.info(`usuarios: ${admin} agregó a ${login} (${role})`);
  if (typeof body.email !== 'string' || !body.email.trim()) return { login };
  return { login, ...(await giveUserAccount(admin, login, { email: body.email, name: body.name })) };
}

// The link, for the admin only when the email didn't go out.
const linkFor = ({ sent, url }: { sent: boolean; url?: string }) => ({ sent, ...(url && !sent ? { url } : {}) });

// POST /api/settings/users/<login>/account: their account of ronin (#617).
// The one with that email when there's one (a portal account: from now on
// they're the same), or a new one, and the link to set its password.
export async function giveUserAccount(admin: string, login: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const team = await readTeam();
  if (!team.people[login] && !envAdmins().includes(login)) throw new SettingsError('Esa persona no está en la lista.', { status: 404 });
  const given = await giveAccount(admin, login, { email: body.email, name: body.name });
  applyTeam(await readTeam());
  await recordChange({ login: admin, what: `Usuarios · @${login} · cuenta`, from: '—', to: given.account.email });
  return { account: given.account, ...linkFor(given) };
}

export async function sendUserLink(admin: string, login: string): Promise<unknown> {
  const sent = await resendAccountLink(login);
  await recordChange({
    login: admin,
    what: `Usuarios · @${login} · cuenta`,
    from: '—',
    to: sent.account.hasPassword ? 'enlace para nueva contraseña' : 'invitación de nuevo',
  });
  return { account: sent.account, ...linkFor(sent) };
}

export async function takeUserAccount(admin: string, login: string): Promise<unknown> {
  if (login === admin) throw new SettingsError('No puedes quitarte tu propia cuenta.', { status: 409 });
  await takeAccount(login);
  await recordChange({ login: admin, what: `Usuarios · @${login} · cuenta`, from: 'entra al tablero', to: 'sin cuenta' });
  return { account: null };
}

// POST /api/settings/users/<login>: one change at a time, as the page saves.
export async function updateTeamUser(
  admin: string,
  login: string,
  body: Record<string, unknown>,
  entries: RepoEntry[],
  workspaces: WorkspaceRef[],
): Promise<unknown> {
  const changes: Array<{ what: string; from: string; to: string }> = [];
  // One email per person (#663): an admin changes someone else's, and with
  // it the one their account enters with, first, so a taken one changes nothing.
  if (body.email !== undefined) {
    if (login === admin) throw new SettingsError('No puedes cambiar tu propio correo: pídeselo a otro administrador.', { status: 403 });
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new SettingsError('Ese correo no es válido.');
    try {
      await changeAccountEmail(login, email);
    } catch (error) {
      if (error instanceof DashboardAccountError) throw new SettingsError(error.message);
      throw error;
    }
  }
  await withTeam((team) => {
    if (!team.people[login] && !envAdmins().includes(login)) throw new SettingsError('Esa persona no está en la lista.', { status: 404 });
    const m: Member = { ...(team.people[login] ?? {}) };
    const who = `@${login}`;
    if (body.role !== undefined) {
      if (body.role !== 'admin' && body.role !== 'member') throw new SettingsError('El rol es administrador o miembro.');
      if (envAdmins().includes(login)) throw new SettingsError('Es administrador por DASHBOARD_ADMINS: eso se cambia en .env, no aquí.', { status: 409 });
      if (login === admin && body.role === 'member')
        throw new SettingsError('No puedes quitarte el rol de administrador a ti mismo: pídeselo a otro administrador.', { status: 409 });
      if ((m.role ?? 'member') !== body.role)
        changes.push({ what: `${who} · rol`, from: m.role === 'admin' ? 'Administrador' : 'Miembro', to: body.role === 'admin' ? 'Administrador' : 'Miembro' });
      m.role = body.role;
    }
    for (const field of ['name', 'email'] as const) {
      if (body[field] === undefined) continue;
      const value = typeof body[field] === 'string' ? (body[field] as string).trim() : null;
      if (value === null || value.length > (field === 'name' ? 120 : 254))
        throw new SettingsError(field === 'name' ? 'El nombre no es válido.' : 'El correo no es válido.');
      const clean = field === 'email' ? value.toLowerCase() : value;
      if (field === 'email' && clean && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) throw new SettingsError('Ese correo no es válido.');
      if ((m[field] ?? '') !== clean) changes.push({ what: `${who} · ${field === 'name' ? 'nombre' : 'correo'}`, from: m[field] ?? '—', to: clean || '—' });
      if (clean) m[field] = clean;
      else delete m[field];
    }
    team.people[login] = m;
    applyTeam(team);
  });
  // One name per person (#663): their account's too.
  if (typeof body.name === 'string' && body.name.trim())
    await renameAccount(login, body.name).catch((error) => log.error(`equipo: no se pudo poner el nombre de la cuenta de ${login}`, error));
  for (const change of changes) await recordChange({ login: admin, ...change });
  return userView(login, entries, workspaces);
}

// POST /api/settings/users/<login>/remove. With entrada "lista", they're
// out; with "github", they come back with GitHub's repos and the default set.
export async function removeUser(admin: string, login: string): Promise<unknown> {
  if (envAdmins().includes(login)) throw new SettingsError('Es administrador por DASHBOARD_ADMINS: se quita en .env.', { status: 409 });
  if (login === admin) throw new SettingsError('No puedes quitarte a ti mismo de la lista.', { status: 409 });
  const removed = await withTeam((team) => {
    if (!team.people[login]) return false;
    delete team.people[login];
    applyTeam(team);
    return true;
  });
  if (!removed) throw new SettingsError('Esa persona no está en la lista.', { status: 404 });
  // Their account stays, for the portal; it no longer enters the dashboard.
  await takeAccount(login);
  await recordChange({ login: admin, what: `Usuarios · @${login}`, from: 'en la lista', to: 'quitado' });
  return { ok: true };
}

// POST /api/settings/team: who gets in, and the default set.
export async function updateTeamDefaults(admin: string, body: Record<string, unknown>): Promise<unknown> {
  const changes: Array<{ what: string; from: string; to: string }> = [];
  const view = await withTeam((team) => {
    if (body.entrada !== undefined) {
      if (body.entrada !== 'github' && body.entrada !== 'lista') throw new SettingsError('La entrada es "github" o "lista".');
      const before = entryModeOf(team);
      if (before !== body.entrada)
        changes.push({
          what: 'Usuarios · Entrada',
          from: before === 'github' ? 'quien tenga acceso en GitHub' : 'solo la lista',
          to: body.entrada === 'github' ? 'quien tenga acceso en GitHub' : 'solo la lista',
        });
      team.entrada = body.entrada;
    }
    if (body.porDefecto !== undefined) {
      if (!isSetName(body.porDefecto)) throw new SettingsError('Ese conjunto de permisos no existe.');
      const before = team.porDefecto ?? 'todo';
      if (before !== body.porDefecto) changes.push({ what: 'Usuarios · Permisos por defecto', from: SET_NAME[before], to: SET_NAME[body.porDefecto] });
      team.porDefecto = body.porDefecto;
    }
    applyTeam(team);
    return { entrada: entryModeOf(team), porDefecto: team.porDefecto ?? 'todo' };
  });
  for (const change of changes) await recordChange({ login: admin, ...change });
  return view;
}
