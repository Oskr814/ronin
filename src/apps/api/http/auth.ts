import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { log } from '@platform/logger.js';
import { timedGithub } from '@platform/timing.js';
import { parseCookies } from '@platform/http/cookies.js';
import type { Session } from '@domains/access/http.js';
import { githubFetch } from '@platform/github/rest.js';
import { authLog } from './auth-log.js';
import { newSessionId, sessionStore, type SessionStore } from './sessions.js';

// Login with GitHub for the dashboard (#65). The OAuth App asks for the
// `repo` scope (#93): what the dashboard does on GitHub — a comment, a
// review — goes out as whoever logged in, not as ronin. The dashboard is
// only reachable on the tailnet, which is why a token that can write is
// acceptable. Who gets in (#106): the DASHBOARD_ADMINS, and anyone who can
// triage a repo of repos.json on GitHub (access/access.ts decides, through
// `canEnter`); DASHBOARD_ALLOWED_USERS, when set, narrows that to a list.
//
// The session is a cookie with the login, the expiry, the GitHub token and
// a random id, encrypted with AES-256-GCM under a key derived from the
// session secret: GCM both hides the token and rejects a cookie changed by
// hand. The id names the session on the server (sessions.ts), checked on
// every request: logging out, logging in again or GitHub refusing the token
// end it there, and the cookie stops working although it still decrypts.
// Logging out revokes the token on GitHub too. The lists are checked on
// every request, not only at login: taking someone off them locks them out
// right away.
//
// The cookie's name starts with __Host-: the browser only takes it Secure,
// with Path=/ and without Domain, so no other site on the same host (a
// preview on another port, say) can set one in its place.

export interface AuthConfig {
  url: string;
  githubClientId: string;
  githubClientSecret: string;
  sessionSecret: string;
  admins: string[];
  allowedUsers: string[];
  sessionDays: number;
}

export const SESSION_COOKIE = '__Host-ronin_session';
// The name it had before: no longer a session, but its token is still
// revoked at the next login, and the cookie cleared.
const LEGACY_SESSION_COOKIE = 'ronin_session';
// Only on /api/auth, so __Secure- rather than __Host- (which asks for Path=/).
const STATE_COOKIE = '__Secure-ronin_oauth_state';
const STATE_MAX_AGE_S = 600;
// Where the person was when the login started, to go back there after it.
const NEXT_COOKIE = '__Secure-ronin_oauth_next';

// A path of the dashboard's own to go back to, or '/': never another site
// (`//host`, `/\\host`) nor the login itself.
export function safeNext(next: string | null | undefined): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.includes('\\') || next.startsWith('/api/') || next.length > 512) return '/';
  return next;
}
export const OAUTH_SCOPE = 'repo';
// Cookies of an older format (the HMAC-signed one, without a token; v2,
// without a session id) don't start with this, so they read as no session
// and the page asks to log in.
const SESSION_VERSION = 'v3';
// The one before, still opened at login to revoke its token.
const PREVIOUS_SESSION_VERSION = 'v2';

// A session as the dashboard sees it, with the id that names it on the server.
export type AuthSession = Session & { sid: string };

// What's missing for the dashboard to run; empty means it can. In personal
// mode (#503) there's no OAuth App: only the secret, which personal.ts makes.
export function missingAuthConfig(config: AuthConfig, opts: { personal?: boolean } = {}): string[] {
  if (opts.personal) return config.sessionSecret.length < 32 ? ['DASHBOARD_SESSION_SECRET (32+ caracteres)'] : [];

  const missing: string[] = [];
  if (!config.url) missing.push('DASHBOARD_URL');
  if (!config.githubClientId) missing.push('DASHBOARD_GITHUB_CLIENT_ID');
  if (!config.githubClientSecret) missing.push('DASHBOARD_GITHUB_CLIENT_SECRET');
  if (config.sessionSecret.length < 32) missing.push('DASHBOARD_SESSION_SECRET (32+ caracteres)');
  return missing;
}

function sessionKey(secret: string): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, '', 'ronin-dashboard-session', 32));
}

export function sealSession(session: AuthSession, secret: string, days: number, now = Date.now()): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', sessionKey(secret), iv);
  const plain = JSON.stringify({ login: session.login.toLowerCase(), token: session.token, sid: session.sid, exp: now + days * 24 * 60 * 60 * 1000 });
  const sealed = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [SESSION_VERSION, iv, sealed, cipher.getAuthTag()].map((part) => (typeof part === 'string' ? part : part.toString('base64url'))).join('.');
}

function openSession(value: string, secret: string, versions = [SESSION_VERSION]): { login?: unknown; token?: unknown; sid?: unknown; exp?: unknown } | null {
  const [version, iv, sealed, tag, ...rest] = value.split('.');
  if (!versions.includes(version) || !iv || !sealed || !tag || rest.length > 0) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', sessionKey(secret), Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    const plain = Buffer.concat([decipher.update(Buffer.from(sealed, 'base64url')), decipher.final()]).toString('utf8');
    return JSON.parse(plain);
  } catch {
    return null;
  }
}

// A request's session, or null: no cookie, an older format, one that
// doesn't decrypt (another secret, changed by hand), expired, of someone
// DASHBOARD_ALLOWED_USERS no longer lets in, or one the server no longer
// has (logged out, logged in again, refused by GitHub).
export async function readSession(req: IncomingMessage, config: AuthConfig, sessions: SessionStore, now = Date.now()): Promise<AuthSession | null> {
  const value = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  const opened = value ? openSession(value, config.sessionSecret) : null;
  if (!opened) return null;
  const { login, token, sid, exp } = opened;
  if (typeof login !== 'string' || typeof token !== 'string' || !token || typeof sid !== 'string' || !sid || typeof exp !== 'number' || exp <= now) return null;
  if (!mayEnter(config, login)) return null;
  const stored = await sessions.find(sid);
  if (!stored || stored.login !== login || stored.expiresAt <= now) return null;
  return { login, token, sid };
}

// What the lists say about a login; GitHub has the last word on everyone
// but the admins (`canEnter`, at login, and access/access.ts on every request).
function mayEnter(config: AuthConfig, login: string): boolean {
  return config.admins.includes(login) || config.allowedUsers.length === 0 || config.allowedUsers.includes(login);
}

export async function sessionLogin(req: IncomingMessage, config: AuthConfig, sessions: SessionStore, now = Date.now()): Promise<string | null> {
  return (await readSession(req, config, sessions, now))?.login ?? null;
}

// Secure, and without Domain: what both prefixes, __Host- and __Secure-, ask for.
export function cookie(name: string, value: string, maxAgeS: number, path = '/'): string {
  return `${name}=${encodeURIComponent(value)}; Path=${path}; Max-Age=${maxAgeS}; HttpOnly; Secure; SameSite=Lax`;
}

function redirect(res: ServerResponse, location: string, cookies: string[] = []): void {
  res.writeHead(302, { Location: location, ...(cookies.length ? { 'Set-Cookie': cookies } : {}) }).end();
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }).end(JSON.stringify(body));
}

function text(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end(body);
}

const callbackUrl = (config: AuthConfig) => `${config.url}/api/auth/callback`;

// GitHub's side of the flow, apart so tests can stand in for it.
export interface GithubOAuth {
  // The token and the scopes the person actually granted.
  exchangeCode(code: string, config: AuthConfig): Promise<{ token: string; scopes: string[] }>;
  userLogin(token: string): Promise<string>;
  revokeToken(token: string, config: AuthConfig): Promise<void>;
}

export const githubOAuth: GithubOAuth = {
  async exchangeCode(code, config) {
    const response = await timedGithub(() =>
      fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id: config.githubClientId, client_secret: config.githubClientSecret, code, redirect_uri: callbackUrl(config) }),
      }),
    );
    const body = (await response.json()) as { access_token?: string; scope?: string; error?: string };
    if (!body.access_token) throw new Error(`GitHub no devolvió un token: ${body.error ?? response.status}`);
    return {
      token: body.access_token,
      scopes: (body.scope ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    };
  },
  async userLogin(token) {
    const response = await githubFetch('/user', { token });
    if (!response.ok) throw new Error(`GitHub /user respondió ${response.status}`);
    const body = (await response.json()) as { login?: string };
    if (!body.login) throw new Error('GitHub /user no trajo el login');
    return body.login;
  },
  async revokeToken(token, config) {
    const basic = Buffer.from(`${config.githubClientId}:${config.githubClientSecret}`).toString('base64');
    const response = await githubFetch(`/applications/${config.githubClientId}/token`, {
      method: 'DELETE',
      authorization: `Basic ${basic}`,
      body: { access_token: token },
    });
    // 404: GitHub no longer knows it (revoked from the account settings).
    if (!response.ok && response.status !== 404) throw new Error(`GitHub respondió ${response.status} al revocar el token`);
  },
};

// Where the tokens handed out are kept (tokens.ts), apart so tests can do
// without the database. The default keeps none.
export interface TokenLedger {
  // A login got in with it: kept, and the ones no session can use anymore revoked.
  issued(login: string, token: string): Promise<void>;
  // ronin revoked it on GitHub: no longer kept.
  revoked(token: string): Promise<void>;
  // A deploy decision still needs it to approve its PR as them.
  needed(login: string, token: string): Promise<boolean>;
}

const NO_LEDGER: TokenLedger = { issued: async () => {}, revoked: async () => {}, needed: async () => false };

// /api/auth/*. Returns false for a path it doesn't own.
// Whether a login with this token gets in, past the lists: an admin always,
// anyone else only with some repo to see (access/access.ts). The default is the
// lists alone.
export type CanEnter = (login: string, token: string) => Promise<boolean>;

export async function handleAuth(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  config: AuthConfig,
  github: GithubOAuth = githubOAuth,
  canEnter: CanEnter = async (login) => config.admins.includes(login),
  ledger: TokenLedger = NO_LEDGER,
  sessions: SessionStore = sessionStore,
): Promise<boolean> {
  if (path === '/api/auth/login' && req.method === 'GET') {
    const state = randomBytes(16).toString('base64url');
    const params = new URLSearchParams({
      client_id: config.githubClientId,
      redirect_uri: callbackUrl(config),
      scope: OAUTH_SCOPE,
      state,
      allow_signup: 'false',
    });
    const next = safeNext(new URL(req.url ?? '/', 'http://localhost').searchParams.get('next'));
    redirect(res, `https://github.com/login/oauth/authorize?${params}`, [
      cookie(STATE_COOKIE, state, STATE_MAX_AGE_S, '/api/auth'),
      cookie(NEXT_COOKIE, next, STATE_MAX_AGE_S, '/api/auth'),
    ]);
    return true;
  }

  if (path === '/api/auth/callback' && req.method === 'GET') {
    const query = new URL(req.url ?? '/', 'http://localhost').searchParams;
    const cookies = parseCookies(req.headers.cookie);
    const expected = cookies[STATE_COOKIE];
    const clearState = cookie(STATE_COOKIE, '', 0, '/api/auth');
    const clearNext = cookie(NEXT_COOKIE, '', 0, '/api/auth');
    const state = query.get('state') ?? '';
    if (!expected || expected.length !== state.length || !timingSafeEqual(Buffer.from(expected), Buffer.from(state))) {
      text(res, 400, 'El login venció o no empezó aquí. Vuelve a entrar desde el tablero.');
      return true;
    }
    const code = query.get('code');
    if (!code) {
      text(res, 400, 'GitHub no devolvió el código de autorización.');
      return true;
    }
    let login: string;
    let granted: { token: string; scopes: string[] };
    try {
      granted = await github.exchangeCode(code, config);
      login = (await github.userLogin(granted.token)).toLowerCase();
    } catch (error) {
      log.error('tablero: falló el login con GitHub', error);
      text(res, 502, 'No se pudo completar el login con GitHub. Vuelve a intentarlo.');
      return true;
    }
    const drop = () => github.revokeToken(granted.token, config).catch((error) => log.error(`tablero: no se pudo revocar el token de ${login}`, error));
    let enters = false;
    try {
      enters = mayEnter(config, login) && (await canEnter(login, granted.token));
    } catch (error) {
      log.error(`tablero: no se pudo ver a qué repositorios tiene acceso ${login}`, error);
    }
    if (!enters) {
      authLog(`login rechazado para ${login}: no es administrador ni puede ver ningún repositorio`);
      await drop();
      res
        .writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Set-Cookie': [clearState] })
        .end(`${login} no tiene acceso a este tablero: hace falta poder gestionar issues (triage) en alguno de sus repositorios de GitHub.`);
      return true;
    }
    // The person can uncheck the scope on GitHub's page; without it the
    // dashboard couldn't act as them.
    if (!granted.scopes.includes(OAUTH_SCOPE)) {
      log.info(`tablero: ${login} no dio el permiso ${OAUTH_SCOPE}`);
      await drop();
      res
        .writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Set-Cookie': [clearState] })
        .end(`El tablero necesita el permiso "${OAUTH_SCOPE}" de GitHub para comentar y aprobar a tu nombre. Vuelve a entrar y acéptalo.`);
      return true;
    }
    // The new session on the server, and none of theirs from before: a
    // login ends every other session of the person, on every browser.
    const sid = newSessionId();
    let ended: number;
    try {
      ended = await sessions.removeLogin(login);
      await sessions.add(sid, { login, expiresAt: Date.now() + config.sessionDays * 24 * 60 * 60 * 1000 });
    } catch (error) {
      log.error(`tablero: no se pudo guardar la sesión de ${login}`, error);
      await drop();
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8', 'Set-Cookie': [clearState] }).end('No se pudo abrir la sesión. Vuelve a intentarlo.');
      return true;
    }
    const previous = cookies[SESSION_COOKIE] ?? cookies[LEGACY_SESSION_COOKIE];
    authLog(`${login} entró${previous ? '' : ' (sin la sesión anterior de este navegador)'}${ended ? `; se cerraron ${ended} sesión(es) anterior(es)` : ''}`);
    // The token of the session this browser had (expired or not, it still
    // lives on GitHub) goes: GitHub keeps ten per person and revokes the
    // oldest, which could be one another device is still using (#445). After
    // the ledger moved the deploy decisions waiting on it to the new token.
    const before = previous ? openSession(previous, config.sessionSecret, [SESSION_VERSION, PREVIOUS_SESSION_VERSION]) : null;
    const old = typeof before?.token === 'string' && before.token && before.token !== granted.token ? before.token : null;
    void (async () => {
      await ledger.issued(login, granted.token).catch((error) => log.error(`tablero: no se pudo guardar el token de ${login}`, error));
      if (!old) return;
      await github
        .revokeToken(old, config)
        .then(() => ledger.revoked(old))
        .catch((error) => log.error(`tablero: no se pudo revocar el token anterior de ${login}`, error));
    })();
    const clearLegacy = cookies[LEGACY_SESSION_COOKIE] !== undefined ? [cookie(LEGACY_SESSION_COOKIE, '', 0)] : [];
    redirect(res, safeNext(cookies[NEXT_COOKIE]), [
      clearState,
      clearNext,
      ...clearLegacy,
      cookie(SESSION_COOKIE, sealSession({ login, token: granted.token, sid }, config.sessionSecret, config.sessionDays), config.sessionDays * 24 * 60 * 60),
    ]);
    return true;
  }

  if (path === '/api/auth/logout' && req.method === 'POST') {
    // The session goes on the server and the cookie on the browser, either
    // way; a token GitHub couldn't revoke is logged.
    // Unless a deploy decision of theirs still has to approve its PR with
    // it: then it stays on GitHub until used, and the next login moves the
    // decision to its token and revokes this one once it's old.
    const session = await readSession(req, config, sessions);
    const opened = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    const sid = opened ? openSession(opened, config.sessionSecret)?.sid : undefined;
    if (typeof sid === 'string' && sid) await sessions.remove(sid).catch((error) => log.error('tablero: no se pudo borrar la sesión al salir', error));
    if (session && (await ledger.needed(session.login, session.token).catch(() => false)))
      authLog(`${session.login} salió; su token queda para una decisión de despliegue pendiente`);
    else if (session) {
      await github
        .revokeToken(session.token, config)
        .then(async () => {
          await ledger.revoked(session.token);
          authLog(`${session.login} salió`);
        })
        .catch((error) => log.error(`tablero: no se pudo revocar el token de ${session.login} al salir`, error));
    }
    res.writeHead(204, { 'Set-Cookie': [cookie(SESSION_COOKIE, '', 0)] }).end();
    return true;
  }

  if (path === '/api/auth/me' && req.method === 'GET') {
    const login = await sessionLogin(req, config, sessions);
    if (login) json(res, 200, { login });
    else json(res, 401, { error: 'sin sesión' });
    return true;
  }

  return false;
}
