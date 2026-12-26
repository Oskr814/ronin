import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { handleAuth, readSession, type AuthConfig, type AuthDeps } from './auth.js';
import { config } from '@platform/config/config.js';
import { cachedSessions, sessionStore, type SessionStore } from './sessions.js';
import { log } from '@platform/logger.js';
import type { Session, Access } from '@domains/access/types.js';
import { teamAccess } from '@domains/access/team.js';
import { loadRepos } from '@platform/config/repos.js';
import { handleAsker } from '../asker.js';
import { handleDashboard } from './dashboard.js';
import { handleGithubWebhook } from '../webhooks/github.js';
import { GITHUB_WEBHOOK_PATHS } from './public.js';
import { serveStatic, staticAsk, WEB_ROOT } from './static.js';
import { connectedGithubToken } from '@domains/access/my-accounts.js';
import { handleLocalAuth, localHostAllowed, localOriginAllowed, type PersonalAuth } from './local-login.js';
import { handleRunner, RUNNER_PREFIX } from './runner-api.js';
import { handleLiveRelay, LIVE_RELAY_PREFIX } from './live-relay.js';

// What the tailnet listener serves (#65): the whole API under /api and the
// web app (src/apps/dashboard/public/) everywhere else. Only the tailnet reaches it — it
// listens on 127.0.0.1 and `tailscale serve` publishes it — and on top of
// that, everything but the login asks for a session of ronin's (auth.ts).

// Inline style attributes are allowed (the app sets widths and colors with
// them); scripts only from the app's own files.
// Forms post only here, and to GitHub: creating ronin's GitHub App posts
// its manifest there from the browser (#610, domains/workspaces/github-app.ts).
export const SECURITY_HEADERS = {
  'Content-Security-Policy': `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://avatars.githubusercontent.com; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' ${config.githubWebUrl}`,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
};

// The chat of «Ajustar en vivo» a spec's prototype (#931): the one of a live
// preview (src/apps/live), at the same paths its proxy serves it, framed only
// by the dashboard's own pages (apps/api/dashboard/spec-live.ts).
const LIVE_PREFIX = '/__ronin/';
const LIVE_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'";

async function serveLiveChat(path: string, req: IncomingMessage, res: ServerResponse, root: string): Promise<void> {
  res.setHeader('Content-Security-Policy', LIVE_CSP);
  // The dashboard's own fonts, not a copy.
  if (path.startsWith('/fonts/')) await serveStatic(path, res, root, staticAsk(req));
  else await serveStatic(path === '/chat' || path === '/chat/' ? '/index.html' : path, res, join(root, '..', 'live'), staticAsk(req));
}

type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

// The repos a session sees (access/access.ts), from repos.json.
type AccessOf = (session: Session) => Promise<Access>;

// The person's GitHub account, connected in «Mis cuentas» (#617): its token, or null.
type ConnectedToken = (login: string) => Promise<string | null>;

export interface TailnetOptions {
  webRoot?: string;
  access?: AccessOf;
  sessions?: SessionStore;
  auth?: AuthDeps;
  connected?: ConnectedToken;
  // One person (#503): only this machine, and a link instead of the accounts (local-login.ts).
  personal?: PersonalAuth;
}

export function createTailnetHandler(auth: AuthConfig, options: TailnetOptions = {}): Handler {
  const root = options.webRoot ?? WEB_ROOT;
  // The sessions on the server (sessions.ts), each read at most every few
  // seconds: a page makes several requests at once.
  const sessions = cachedSessions(options.sessions ?? sessionStore);
  const personal = options.personal;
  // The team in Ajustes (#174, access/team.ts) on top of GitHub's answer: its admins, hidden repos and permissions.
  const accessOf: AccessOf = options.access ?? (async (session) => teamAccess(session, await loadRepos()));
  const connected = options.connected ?? connectedGithubToken;
  // What it does on GitHub as the person goes with the account they
  // connected in «Mis cuentas» (#617); with one person, their own token
  // until they connect one. Without either, what needs it says so.
  const tokenOf = async (login: string): Promise<string> => {
    const own = await connected(login).catch((error: unknown) => {
      log.error(`tablero: no se pudo leer la cuenta de GitHub conectada de ${login}`, error);
      return null;
    });

    return own ?? personal?.token() ?? '';
  };
  return async (req, res) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    const method = req.method ?? 'GET';

    if (personal && !localHostAllowed(req, auth)) {
      res.writeHead(403).end();
      return;
    }

    // A preview's chat process (#1084): its own key, not a session.
    if (path.startsWith(LIVE_RELAY_PREFIX)) {
      await handleLiveRelay(req, res, path, { accessOf, tokenOf });
      return;
    }

    // A machine that runs a workspace's work (#1340): its own credential, not a session.
    if (path.startsWith(RUNNER_PREFIX)) {
      await handleRunner(req, res);
      return;
    }

    // GitHub's deliveries work here too: the same handler, its own signature.
    if (method === 'POST' && GITHUB_WEBHOOK_PATHS.includes(path)) {
      await handleGithubWebhook(req, res);
      return;
    }

    // A change asked from another site never goes through, whatever its cookies.
    const origin = req.headers.origin;
    const foreign = personal ? !localOriginAllowed(req) : origin !== undefined && origin !== auth.url;
    if (method !== 'GET' && method !== 'HEAD' && foreign) {
      res.writeHead(403).end();
      return;
    }

    if (path.startsWith('/api/')) {
      const authed = personal
        ? await handleLocalAuth(req, res, path, auth, personal, sessions)
        : await handleAuth(req, res, path, auth, sessions, options.auth);
      if (authed) return;
      const signedIn = await readSession(req, auth, sessions);
      if (!signedIn) {
        // With one person (#503) it says it's entered by a link.
        res
          .writeHead(401, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
          .end(JSON.stringify({ error: 'sin sesión', entry: personal ? 'link' : 'password' }));
        return;
      }
      // Someone with the role Pedidos (#1467) has their own API, and never this one's.
      if (signedIn.asker) {
        await handleAsker(req, res, signedIn.asker);
        return;
      }
      const session: Session = { login: signedIn.login, token: await tokenOf(signedIn.login) };
      // Which repos it sees (#106), every request: someone taken off a repo
      // on GitHub stops seeing it within the cache's minutes. With none, the
      // page says how to get some.
      const access = await accessOf(session);
      if (await handleDashboard(req, res, path, session, access)) return;
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'no existe' }));
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }
    if (path.startsWith(LIVE_PREFIX)) {
      await serveLiveChat(path.slice(LIVE_PREFIX.length - 1), req, res, root);
      return;
    }
    await serveStatic(path, res, root, staticAsk(req));
  };
}
