import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { log } from '@platform/logger.js';
import { parseCookies } from '@platform/http/cookies.js';
import { findUserByEmail, normalizeEmail, recordLogin, redeemLink, userForLink } from '@domains/access/accounts.js';
import { askerSession, entersToAsk, isAskerSession } from '@domains/access/askers.js';
import type { PortalUser } from '@domains/access/types.js';
import { burnPasswordCheck, hashPassword, PasswordBusyError, passwordProblem, verifyPassword } from '@domains/access/password.js';
import { RateLimit, takeAttempt, undoAttempt, type Attempt } from '@domains/portal/rate-limit.js';
import { clientIp } from '@platform/http/client-ip.js';
import { readCapped } from '@platform/http/read-body.js';
import { sendDashboardLink } from '@domains/access/dashboard-accounts.js';
import type { Send } from '@domains/access/types.js';
import { accountOf, forgetAccount } from '@domains/access/account-cache.js';
import { authLog } from './auth-log.js';
import { newSessionId, sessionStore, type SessionStore } from './sessions.js';

// The dashboard's login (#617): ronin's own accounts, with an email and a
// password (domains/access/accounts.ts, the same the portal uses), each
// entering as its login (domains/access/dashboard-accounts.ts). Nobody signs
// up: an admin gives the account and the person sets their password from a
// link by email, which is also how a forgotten one is changed. GitHub is no
// longer the way in: what the dashboard does on GitHub as the person goes
// with the account they connect in «Mis cuentas» (access/my-accounts.ts).
// Who gets in: an account with a login, enabled, with its password set,
// of an admin (DASHBOARD_ADMINS and the team's) or of someone of the team in
// Ajustes → Usuarios (#834).
//
// The session is a cookie with the login, the account and the version of
// its password, a random id and the expiry, encrypted with AES-256-GCM
// under a key derived from the session secret: GCM rejects a cookie changed
// by hand. The id names the session on the server (sessions.ts), checked on
// every request: logging out ends it there. Changing the password, taking
// the account's login away or disabling it ends every session it had (its
// version goes up). The lists are checked on every request too: taking
// someone off them locks them out right away.
//
// The cookie's name starts with __Host-: the browser only takes it Secure,
// with Path=/ and without Domain, so no other site on the same host (a
// preview on another port, say) can set one in its place.

export interface AuthConfig {
  url: string;
  sessionSecret: string;
  admins: string[];
  allowedUsers: string[];
  sessionDays: number;
}

export const SESSION_COOKIE = '__Host-ronin_session';

// A path of the dashboard's own to go back to, or '/': never another site
// (`//host`, `/\\host`) nor the API.
export function safeNext(next: string | null | undefined): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.includes('\\') || next.startsWith('/api/') || next.length > 512) return '/';
  return next;
}

// Cookies of an older format (v3 carried a GitHub token, from the login
// with GitHub) don't start with this, so they read as no session and the
// page asks to log in.
const SESSION_VERSION = 'v4';

// A session as the server sees it: the login, the id that names it on the
// server and, entered with a password, the account and its version (the
// one-use link of personal mode has none).
export interface AuthSession {
  login: string;
  sid: string;
  account?: { id: string; version: number };
  // Of someone with the role Pedidos (#1467): their account, instead of a
  // login of the team's. What they reach is apps/api/asker.ts.
  asker?: PortalUser;
}

// What's missing for the dashboard to run; empty means it can.
export function missingAuthConfig(config: AuthConfig, opts: { personal?: boolean } = {}): string[] {
  const missing: string[] = [];
  if (!opts.personal && !config.url) missing.push('DASHBOARD_URL');
  if (config.sessionSecret.length < 32) missing.push('DASHBOARD_SESSION_SECRET (32+ caracteres)');
  return missing;
}

function sessionKey(secret: string): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, '', 'ronin-dashboard-session', 32));
}

export function sealSession(session: AuthSession, secret: string, days: number, now = Date.now()): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', sessionKey(secret), iv);
  const plain = JSON.stringify({
    login: session.login.toLowerCase(),
    sid: session.sid,
    ...(session.account ? { uid: session.account.id, ver: session.account.version } : {}),
    exp: now + days * 24 * 60 * 60 * 1000,
  });
  const sealed = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [SESSION_VERSION, iv, sealed, cipher.getAuthTag()].map((part) => (typeof part === 'string' ? part : part.toString('base64url'))).join('.');
}

function openSession(value: string, secret: string): { login?: unknown; sid?: unknown; uid?: unknown; ver?: unknown; exp?: unknown } | null {
  const [version, iv, sealed, tag, ...rest] = value.split('.');
  if (version !== SESSION_VERSION || !iv || !sealed || !tag || rest.length > 0) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', sessionKey(secret), Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    const plain = Buffer.concat([decipher.update(Buffer.from(sealed, 'base64url')), decipher.final()]).toString('utf8');
    return JSON.parse(plain);
  } catch {
    return null;
  }
}

// Whether an account enters the dashboard as its login, now.
const accountEnters = (user: PortalUser | undefined, login: string, version?: number): boolean =>
  Boolean(user && !user.disabled && user.passwordHash && user.login === login && (version === undefined || user.sessionVersion === version));

// A request's session, or null: no cookie, an older format, one that
// doesn't decrypt (another secret, changed by hand), expired, of someone
// the lists no longer let in, one the server no longer has (logged out), or
// of an account that changed its password or no longer enters.
export async function readSession(req: IncomingMessage, config: AuthConfig, sessions: SessionStore, now = Date.now()): Promise<AuthSession | null> {
  const value = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  const opened = value ? openSession(value, config.sessionSecret) : null;
  if (!opened) return null;
  const { login, sid, uid, ver, exp } = opened;
  if (typeof login !== 'string' || typeof sid !== 'string' || !sid || typeof exp !== 'number' || exp <= now) return null;
  if (!isAskerSession(login) && !mayEnter(config, login)) return null;
  const stored = await sessions.find(sid);
  if (!stored || stored.login !== login || stored.expiresAt <= now) return null;
  if (isAskerSession(login)) return askerOf(sid, uid, ver, login, now);
  if (uid === undefined) return { login, sid };
  if (typeof uid !== 'string' || typeof ver !== 'number') return null;
  if (!accountEnters(await accountOf(uid, now), login, ver)) return null;
  return { login, sid, account: { id: uid, version: ver } };
}

// The session of someone with the role Pedidos, while their account has it.
async function askerOf(sid: string, id: unknown, version: unknown, login: string, now: number): Promise<AuthSession | null> {
  if (typeof id !== 'string' || typeof version !== 'number') return null;
  const user = await accountOf(id, now);
  if (!user?.passwordHash || user.sessionVersion !== version || askerSession(user.id) !== login || !entersToAsk(user)) return null;

  return { login, sid, account: { id, version }, asker: user };
}

// How an account enters, or null: as its login, if the lists let it in, or to ask.
function entryOf(config: AuthConfig, user: PortalUser): string | null {
  if (user.login) return mayEnter(config, user.login) ? user.login : null;

  return entersToAsk(user) ? askerSession(user.id) : null;
}

// What the lists say about a login: the admins and the team, nobody else.
function mayEnter(config: AuthConfig, login: string): boolean {
  return config.admins.includes(login) || config.allowedUsers.includes(login);
}

export async function sessionLogin(req: IncomingMessage, config: AuthConfig, sessions: SessionStore, now = Date.now()): Promise<string | null> {
  return (await readSession(req, config, sessions, now))?.login ?? null;
}

// Secure, and without Domain: what the __Host- prefix asks for.
export function cookie(name: string, value: string, maxAgeS: number, path = '/'): string {
  return `${name}=${encodeURIComponent(value)}; Path=${path}; Max-Age=${maxAgeS}; HttpOnly; Secure; SameSite=Lax`;
}

function json(res: ServerResponse, status: number, body: unknown, cookies: string[] = []): void {
  res
    .writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(cookies.length ? { 'Set-Cookie': cookies } : {}) })
    .end(JSON.stringify(body));
}

const BODY_MAX = 16 * 1024;

// The request's JSON object, or null when it isn't one (or too big).
async function readBody(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  if (!(req.headers['content-type'] ?? '').startsWith('application/json')) return null;
  try {
    const parsed = JSON.parse((await readCapped(req, { max: BODY_MAX })).toString('utf8')) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const str = (value: unknown) => (typeof value === 'string' ? value : '');

// Failed logins, and the ones being checked: per email, what stops guessing one account's password; per
// IP, what stops trying many. The links to change a password, fewer.
const WINDOW_MS = 15 * 60_000;
const HOUR_MS = 60 * 60_000;
const loginByEmail = new RateLimit(5, WINDOW_MS);
const loginByIp = new RateLimit(30, WINDOW_MS);
const forgotByEmail = new RateLimit(3, HOUR_MS);
const forgotByIp = new RateLimit(10, HOUR_MS);
const linkByIp = new RateLimit(20, WINDOW_MS);
export function resetAuthLimits(): void {
  for (const limit of [loginByEmail, loginByIp, forgotByEmail, forgotByIp, linkByIp]) limit.reset();
}

const BAD_LOGIN = 'El correo o la contraseña no son correctos.';
const BAD_LINK = 'El enlace venció o ya se usó. Pide uno nuevo desde «¿Olvidaste tu contraseña?».';
const TOO_MANY = 'Demasiados intentos. Espera unos minutos y vuelve a probar.';
const NOT_HERE = 'Tu cuenta no entra a este tablero: pídele acceso a un administrador.';

export interface AuthDeps {
  // How the email with a link goes out (domains/access/dashboard-accounts.ts).
  send?: Send;
}

// A new session for the account, on the server and in the cookie.
async function openFor(user: PortalUser, login: string, config: AuthConfig, sessions: SessionStore): Promise<string> {
  const sid = newSessionId();
  await sessions.add(sid, { login, expiresAt: Date.now() + config.sessionDays * 24 * 60 * 60 * 1000 });
  await recordLogin(user.id).catch((error) => log.error(`tablero: no se pudo anotar la entrada de ${login}`, error));
  return cookie(
    SESSION_COOKIE,
    sealSession({ login, sid, account: { id: user.id, version: user.sessionVersion } }, config.sessionSecret, config.sessionDays),
    config.sessionDays * 24 * 60 * 60,
  );
}

// /api/auth/*. Returns false for a path it doesn't own.
//   POST /api/auth/login     { email, password }: the session
//   POST /api/auth/forgot    { email }: a link to change the password, if the account enters here
//   POST /api/auth/link      { token }: whose password the link sets
//   POST /api/auth/password  { token, password }: sets it, and the session
//   POST /api/auth/logout
//   GET  /api/auth/me
// The answers to /login and /forgot are the same whether the email has an
// account or not, and take as long.
export async function handleAuth(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  config: AuthConfig,
  sessions: SessionStore = sessionStore,
  deps: AuthDeps = {},
): Promise<boolean> {
  try {
    return await authRoutes(req, res, path, config, sessions, deps);
  } catch (error) {
    if (!(error instanceof PasswordBusyError)) throw error;
    json(res, error.status, { error: error.message });
    return true;
  }
}

async function authRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  config: AuthConfig,
  sessions: SessionStore,
  deps: AuthDeps,
): Promise<boolean> {
  const method = req.method ?? 'GET';
  const ip = () => clientIp(req);

  if (path === '/api/auth/login' && method === 'POST') {
    const body = (await readBody(req)) ?? {};
    const email = normalizeEmail(str(body.email));
    const password = str(body.password);
    const attempt: Attempt = [
      [loginByEmail, email],
      [loginByIp, ip()],
    ];
    if (!takeAttempt(attempt)) {
      json(res, 429, { error: TOO_MANY });
      return true;
    }

    let user: PortalUser | undefined;
    let right: boolean;
    try {
      user = email ? await findUserByEmail(email) : undefined;
      right = user?.passwordHash && !user.disabled ? await verifyPassword(password, user.passwordHash) : (await burnPasswordCheck(password), false);
    } catch (error) {
      // It wasn't checked, so it doesn't count.
      undoAttempt(attempt);
      throw error;
    }

    if (!right || !user) {
      authLog(`login fallido para ${email || '(sin correo)'} desde ${ip()}`);
      json(res, 401, { error: BAD_LOGIN, entry: 'password' });
      return true;
    }
    loginByEmail.clear(email);
    loginByIp.undo(ip());
    const login = entryOf(config, user);
    if (!login) {
      authLog(`login rechazado para ${user.email}: su cuenta no entra al tablero`);
      json(res, 403, { error: NOT_HERE, entry: 'password' });
      return true;
    }
    let session: string;
    try {
      session = await openFor(user, login, config, sessions);
    } catch (error) {
      log.error(`tablero: no se pudo guardar la sesión de ${user.login ?? user.email}`, error);
      json(res, 500, { error: 'No se pudo abrir la sesión. Vuelve a intentarlo.' });
      return true;
    }
    authLog(`${user.login ?? user.email} entró`);
    json(res, 200, { login }, [session]);
    return true;
  }

  if (path === '/api/auth/forgot' && method === 'POST') {
    const body = (await readBody(req)) ?? {};
    const email = normalizeEmail(str(body.email));
    if (forgotByIp.blocked(ip()) || forgotByEmail.blocked(email)) {
      json(res, 429, { error: TOO_MANY });
      return true;
    }
    forgotByIp.hit(ip());
    forgotByEmail.hit(email);
    const user = email ? await findUserByEmail(email) : undefined;
    // An account still waiting on its invitation gets a new invitation.
    if (user && !user.disabled && entryOf(config, user))
      await sendDashboardLink(user, user.passwordHash ? 'reset' : 'invite', { dashboardUrl: config.url, send: deps.send });
    res.writeHead(204, { 'Cache-Control': 'no-store' }).end();
    return true;
  }

  if (path === '/api/auth/link' && method === 'POST') {
    const token = str((await readBody(req))?.token);
    if (linkByIp.blocked(ip())) {
      json(res, 429, { error: TOO_MANY });
      return true;
    }
    const user = token ? await userForLink(token) : undefined;
    if (!user?.link || !(user.login || entersToAsk(user))) {
      linkByIp.hit(ip());
      json(res, 404, { error: BAD_LINK });
      return true;
    }
    json(res, 200, { name: user.name, email: user.email, ...(user.login ? { login: user.login } : {}), kind: user.link.kind });
    return true;
  }

  if (path === '/api/auth/password' && method === 'POST') {
    const body = (await readBody(req)) ?? {};
    const token = str(body.token);
    if (linkByIp.blocked(ip())) {
      json(res, 429, { error: TOO_MANY });
      return true;
    }
    const problem = passwordProblem(body.password);
    if (problem) {
      json(res, 400, { error: problem });
      return true;
    }
    const pending = token ? await userForLink(token) : undefined;
    const user = pending && (pending.login || entersToAsk(pending)) ? await redeemLink(token, await hashPassword(body.password as string)) : undefined;
    if (!user) {
      linkByIp.hit(ip());
      json(res, 404, { error: BAD_LINK });
      return true;
    }
    forgetAccount(user.id);
    loginByEmail.clear(user.email);
    authLog(`${user.login ?? user.email} puso su contraseña`);
    const login = entryOf(config, user);
    if (!login) {
      json(res, 403, { error: NOT_HERE });
      return true;
    }
    json(res, 200, { login }, [await openFor(user, login, config, sessions)]);
    return true;
  }

  if (path === '/api/auth/logout' && method === 'POST') {
    const session = await readSession(req, config, sessions);
    if (session) {
      await sessions.remove(session.sid).catch((error) => log.error('tablero: no se pudo borrar la sesión al salir', error));
      authLog(`${session.asker?.email ?? session.login} salió`);
    }
    res.writeHead(204, { 'Set-Cookie': [cookie(SESSION_COOKIE, '', 0)] }).end();
    return true;
  }

  if (path === '/api/auth/me' && method === 'GET') {
    const session = await readSession(req, config, sessions);
    if (session?.asker) json(res, 200, { asker: true, name: session.asker.name });
    else if (session) json(res, 200, { login: session.login });
    else json(res, 401, { error: 'sin sesión', entry: 'password' });
    return true;
  }

  return false;
}
