import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { withJson } from '@platform/fs/atomic-json.js';
import { log } from '@platform/logger.js';
import { parseCookies } from '@platform/http/cookies.js';
import { authLog } from './auth-log.js';
import { cookie, readSession, safeNext, sealSession, SESSION_COOKIE, type AuthConfig } from './auth.js';
import { newSessionId, type SessionStore } from './sessions.js';

// Entering the dashboard with one person (#503, #617): no accounts. ronin is the
// dev's, on their machine; the dashboard
// listens only on the machine. What lets a browser in is a link of one use,
// which ronin prints when it starts and `ronin open` makes again: it opens
// a session with the dev's login, and what the dashboard does on GitHub
// goes with their token: the one they connected in «Mis cuentas», or the one
// ronin works with, if it's theirs (tailnet.ts).
// The link lasts ten minutes and only its hash is kept, in the data
// directory; a second one replaces the first.
//
// The dev's token is never revoked here: leaving only ends the session.

export interface PersonalAuth {
  login: string;
  // The person's own token, asked each time: Ajustes changes it. Empty when
  // ronin works with an App or an account of its own (#1393).
  token: () => string;
  // Where the link's hash is kept: ronin's data directory.
  dataDir: string;
}

const LINK_TTL_MS = 10 * 60 * 1000;

const linkFile = (dataDir: string) => join(dataDir, 'login-link.json');
const hashOf = (code: string) => createHash('sha256').update(code).digest('hex');

interface StoredLink {
  hash?: string;
  // Epoch ms.
  expiresAt?: number;
}

// A new link: the dashboard's address with its code.
export async function issueLoginLink(auth: AuthConfig, personal: Pick<PersonalAuth, 'dataDir'>, now = Date.now()): Promise<string> {
  const code = randomBytes(32).toString('base64url');
  await withJson<StoredLink, void>(
    linkFile(personal.dataDir),
    () => ({}),
    (link) => {
      link.hash = hashOf(code);
      link.expiresAt = now + LINK_TTL_MS;
    },
  );

  return `${auth.url}/api/auth/local?code=${code}`;
}

// Whether the code is the link's, still in time; either way it's used up.
export async function consumeLoginLink(personal: Pick<PersonalAuth, 'dataDir'>, code: string, now = Date.now()): Promise<boolean> {
  return withJson<StoredLink, boolean>(
    linkFile(personal.dataDir),
    () => ({}),
    (link) => {
      const { hash, expiresAt } = link;
      if (!hash || !expiresAt) return false;

      const given = Buffer.from(hashOf(code));
      const valid = given.length === hash.length && timingSafeEqual(given, Buffer.from(hash)) && expiresAt > now;
      if (valid) {
        delete link.hash;
        delete link.expiresAt;
      }

      return valid;
    },
  );
}

// Who may ask: only this machine, by the dashboard's own port: its own name
// (ronin.localhost, the link's), or localhost and 127.0.0.1 for a browser
// that doesn't resolve *.localhost. A page of another site that gets its
// name to point here (DNS rebinding) comes with its own Host, and is refused.
export function localHostAllowed(req: IncomingMessage, auth: AuthConfig): boolean {
  const { hostname, port } = new URL(auth.url);
  const host = (req.headers.host ?? '').toLowerCase();

  return [hostname, 'localhost', '127.0.0.1'].some((name) => host === `${name}:${port}`);
}

// A change asked from anywhere but the page it came in on.
export function localOriginAllowed(req: IncomingMessage): boolean {
  const origin = req.headers.origin;

  return origin === undefined || origin === `http://${(req.headers.host ?? '').toLowerCase()}`;
}

function text(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end(body);
}

// How to get in, said where the dashboard has no button for it: the
// command the dev runs on their machine (scripts/local.sh), not the one
// inside the container (`ronin open`).
export const NEW_LINK =
  'abre el enlace que imprime `scripts/local.sh` al arrancar, o pide uno nuevo con `scripts/local.sh open`, en la carpeta de ronin. Vale 10 minutos y una sola vez.';

// /api/auth/* in personal mode. Returns false for a path it doesn't own.
export async function handleLocalAuth(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  auth: AuthConfig,
  personal: PersonalAuth,
  sessions: SessionStore,
): Promise<boolean> {
  const query = new URL(req.url ?? '/', 'http://localhost').searchParams;

  if (path === '/api/auth/login' && req.method === 'GET') {
    text(res, 401, `Para entrar, ${NEW_LINK}`);
    return true;
  }

  if (path === '/api/auth/local' && req.method === 'GET') {
    if (!(await consumeLoginLink(personal, query.get('code') ?? ''))) {
      authLog('modo personal: un enlace para entrar que no vale (vencido, usado o de otro)');
      text(
        res,
        403,
        'El enlace venció, ya se usó o se pidió otro después: solo vale el último. Para uno nuevo: `scripts/local.sh open`, en la carpeta de ronin.',
      );
      return true;
    }

    const login = personal.login.toLowerCase();
    const sid = newSessionId();
    try {
      await sessions.removeLogin(login);
      await sessions.add(sid, { login, expiresAt: Date.now() + auth.sessionDays * 24 * 60 * 60 * 1000 });
    } catch (error) {
      log.error('tablero: no se pudo guardar la sesión del modo personal', error);
      text(res, 500, 'No se pudo abrir la sesión. Vuelve a intentarlo.');
      return true;
    }

    authLog(`${login} entró con el enlace del modo personal`);
    const session = cookie(SESSION_COOKIE, sealSession({ login, sid }, auth.sessionSecret, auth.sessionDays), auth.sessionDays * 24 * 60 * 60);
    res.writeHead(302, { Location: safeNext(query.get('next')), 'Set-Cookie': [session] }).end();
    return true;
  }

  if (path === '/api/auth/logout' && req.method === 'POST') {
    const session = await readSession(req, auth, sessions);
    if (session) await sessions.remove(session.sid).catch((error) => log.error('tablero: no se pudo borrar la sesión al salir', error));
    res.writeHead(204, { 'Set-Cookie': [cookie(SESSION_COOKIE, '', 0)] }).end();
    return true;
  }

  if (path === '/api/auth/me' && req.method === 'GET') {
    const session = parseCookies(req.headers.cookie)[SESSION_COOKIE] ? await readSession(req, auth, sessions) : null;
    res
      .writeHead(session ? 200 : 401, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
      .end(JSON.stringify(session ? { login: session.login } : { error: 'sin sesión', entry: 'link' }));
    return true;
  }

  return false;
}
