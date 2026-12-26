import type { RepoEntry } from '@platform/agents/repo-context.js';
import { log } from '@platform/logger.js';
import { AccountError, adminView, createUser, getUser, listUsers, updateUser } from '@domains/access/accounts.js';
import type { PortalAdminContext } from './types.js';
import { forgetAccount } from '@domains/access/account-cache.js';
import { sendDashboardLink } from '@domains/access/dashboard-accounts.js';
import type { LinkKind, PortalUser, UserFields } from '@domains/access/types.js';
import { portalApps, validGrants } from './apps.js';
import { startedTodayByUser } from './requests.js';
import { sendPasswordLink } from './send-link.js';
import { record } from '../workspaces/settings.js';
import { DomainError } from '@platform/errors.js';

// The request portal's accounts from the dashboard (#114), for its admins
// only; since #174 they're shown in Ajustes → Usuarios, with the role
// Usuario, and every change goes to the Registro:
//   GET  /api/portal-admin                   the accounts, and the apps that can be granted
//   POST /api/portal-admin/users             { email, name, grants, dailyLimit?, asksInDashboard? }: creates one and emails the invitation
//   POST /api/portal-admin/users/<id>        { name?, grants?, dailyLimit?, disabled?, asksInDashboard? }
//   POST /api/portal-admin/users/<id>/link   emails a new link to set the password
// When an email fails, the answer carries the link so the admin can pass it on.

export class PortalAdminError extends DomainError {}

export async function portalAdminView(ctx: PortalAdminContext) {
  const [users, used] = await Promise.all([listUsers(), startedTodayByUser()]);
  return {
    enabled: ctx.enabled,
    url: ctx.url,
    dailyLimit: ctx.dailyLimit,
    requestsInDashboard: ctx.requestsInDashboard,
    apps: portalApps(ctx.entries),
    // Each one with their requests today, against their daily limit.
    users: users
      .map((u) => ({ ...adminView(u), today: { used: used.get(u.id) ?? 0, limit: u.dailyLimit ?? ctx.dailyLimit } }))
      .sort((a, b) => a.name.localeCompare(b.name, 'es')),
  };
}

type AccountFields = Partial<UserFields> & { disabled?: boolean; asksInDashboard?: boolean };

function fields(body: Record<string, unknown>, entries: RepoEntry[], before?: PortalUser): AccountFields {
  const creating = !before;
  const out: AccountFields = {};
  if (creating || body.name !== undefined) {
    if (typeof body.name !== 'string') throw new PortalAdminError('Falta el nombre.');
    out.name = body.name;
  }
  if (creating || body.grants !== undefined) {
    const grants = validGrants(body.grants ?? [], entries, before?.grants);
    if (!grants) throw new PortalAdminError('Alguna de las aplicaciones no está en el portal (la configuración del repositorio, en Ajustes).');
    out.grants = grants;
  }
  if (body.dailyLimit !== undefined) {
    if (body.dailyLimit !== null && typeof body.dailyLimit !== 'number') throw new PortalAdminError('El tope diario debe ser un número.');
    out.dailyLimit = body.dailyLimit as number | null;
  }
  if (body.disabled !== undefined) {
    if (typeof body.disabled !== 'boolean') throw new PortalAdminError('"disabled" debe ser true o false.');
    out.disabled = body.disabled;
  }
  if (body.asksInDashboard !== undefined) {
    if (typeof body.asksInDashboard !== 'boolean') throw new PortalAdminError('"asksInDashboard" debe ser true o false.');
    out.asksInDashboard = body.asksInDashboard;
  }
  return out;
}

// What an edit changed, in words, for the Registro.
function accountChanges(before: PortalUser, after: PortalUser): Array<{ what: string; from: string; to: string }> {
  const apps = (u: PortalUser) =>
    u.grants
      .map((g) => `${g.repo}:${g.app}`)
      .sort()
      .join(', ') || 'ninguna';
  const limit = (u: PortalUser) => (u.dailyLimit === undefined ? 'el de General' : String(u.dailyLimit));
  const role = (u: PortalUser) => (u.asksInDashboard ? 'Pedidos' : 'Usuario');
  const changes = [];
  if (role(before) !== role(after)) changes.push({ what: 'rol', from: role(before), to: role(after) });
  if (before.name !== after.name) changes.push({ what: 'nombre', from: before.name, to: after.name });
  if (apps(before) !== apps(after)) changes.push({ what: 'apps', from: apps(before), to: apps(after) });
  if (limit(before) !== limit(after)) changes.push({ what: 'pedidos por día', from: limit(before), to: limit(after) });
  if (before.disabled !== after.disabled)
    changes.push({ what: 'cuenta', from: before.disabled ? 'desactivada' : 'activa', to: after.disabled ? 'desactivada' : 'activa' });
  return changes;
}

// Giving the role Pedidos needs the setting on; taking it away doesn't.
function checkRole(ctx: PortalAdminContext, given: AccountFields): void {
  if (given.asksInDashboard && !ctx.requestsInDashboard)
    throw new PortalAdminError('El rol Pedidos está apagado: se enciende en Ajustes → General → Experimental.', { status: 409 });
}

// The link to set the password opens where the account enters: the
// dashboard with the role Pedidos, else the portal.
const sendLink = (ctx: PortalAdminContext, user: PortalUser, kind: LinkKind) =>
  ctx.requestsInDashboard && user.asksInDashboard
    ? sendDashboardLink(user, kind, { dashboardUrl: ctx.dashboardUrl, send: ctx.send })
    : sendPasswordLink(user, kind, { portalUrl: ctx.url, entries: ctx.entries, send: ctx.send });

const linkResult = (sent: boolean, url: string) => (sent ? { sent } : { sent, url });

// Every change needs the portal configured, and an account's own errors
// (a repeated email, a grant that doesn't exist) are the admin's to fix.
async function change<T>(ctx: PortalAdminContext, fn: () => Promise<T>): Promise<T> {
  if (!ctx.enabled) throw new PortalAdminError('El portal no está configurado: falta PORTAL_URL o PORTAL_SESSION_SECRET en .env.', { status: 409 });
  try {
    return await fn();
  } catch (error) {
    if (error instanceof AccountError) throw new PortalAdminError(error.message);
    throw error;
  }
}

export function createAccount(ctx: PortalAdminContext, body: Record<string, unknown>) {
  return change(ctx, async () => {
    if (typeof body.email !== 'string') throw new PortalAdminError('Falta el correo.');
    const given = fields(body, ctx.entries);
    checkRole(ctx, given);
    const user = await createUser({ ...(given as AccountFields & UserFields), email: body.email, createdBy: ctx.admin });
    log.info(`portal: ${ctx.admin} creó la cuenta de ${user.email}`);
    await record({
      login: ctx.admin,
      what: `Usuarios · ${user.email}`,
      from: '—',
      to: user.asksInDashboard ? 'invitado con el rol Pedidos' : 'invitado al portal',
    });
    const { sent, url } = await sendLink(ctx, user, 'invite');
    return { user: adminView((await getUser(user.id)) ?? user), ...linkResult(sent, url) };
  });
}

export function sendAccountLink(ctx: PortalAdminContext, id: string) {
  return change(ctx, async () => {
    const user = await getUser(id);
    if (!user) throw new PortalAdminError('No existe esa cuenta.', { status: 404 });
    const { sent, url } = await sendLink(ctx, user, user.passwordHash ? 'reset' : 'invite');
    await record({
      login: ctx.admin,
      what: `Usuarios · ${user.email}`,
      from: '—',
      to: user.passwordHash ? 'enlace para nueva contraseña' : 'invitación de nuevo',
    });
    return { user: adminView((await getUser(user.id)) ?? user), ...linkResult(sent, url) };
  });
}

export function editAccount(ctx: PortalAdminContext, id: string, body: Record<string, unknown>) {
  return change(ctx, async () => {
    const before = await getUser(id);
    if (!before) throw new PortalAdminError('No existe esa cuenta.', { status: 404 });
    // Your own account is how you enter the dashboard: disabled, nobody
    // could turn it back on from here.
    if (body.disabled === true && before.login === ctx.admin)
      throw new PortalAdminError('Es tu cuenta: con ella entras al tablero. Otro administrador puede desactivarla.', { status: 409 });

    const given = fields(body, ctx.entries, before);
    checkRole(ctx, given);
    const user = await updateUser(id, given);
    // Its sessions of the dashboard see it now, not in a few seconds.
    forgetAccount(id);
    for (const change of accountChanges(before, user))
      await record({ login: ctx.admin, what: `Usuarios · ${user.email} · ${change.what}`, from: change.from, to: change.to });
    log.info(
      `portal: ${ctx.admin} cambió la cuenta de ${user.email}${body.disabled === true ? ' (desactivada)' : body.disabled === false ? ' (reactivada)' : ''}`,
    );
    return { user: adminView(user) };
  });
}

// By the path, as the routes are (apps/api/dashboard/portal.ts).
export async function runPortalAdmin(ctx: PortalAdminContext, path: string, body: Record<string, unknown>) {
  if (path === '/api/portal-admin/users') return createAccount(ctx, body);
  const link = /^\/api\/portal-admin\/users\/([\w-]+)\/link$/.exec(path);
  if (link) return sendAccountLink(ctx, link[1]);
  const edit = /^\/api\/portal-admin\/users\/([\w-]+)$/.exec(path);
  if (edit) return editAccount(ctx, edit[1], body);
  throw new PortalAdminError('No existe.', { status: 404 });
}
