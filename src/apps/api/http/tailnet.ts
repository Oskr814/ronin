import type { IncomingMessage, ServerResponse } from 'node:http';
import { githubOAuth, handleAuth, readSession, type AuthConfig, type GithubOAuth, type TokenLedger } from './auth.js';
import { dbLedger } from './tokens.js';
import { cachedSessions, sessionStore, type SessionStore } from './sessions.js';
import { authLog } from './auth-log.js';
import { log } from '@platform/logger.js';
import type { Session } from '@domains/access/http.js';
import type { Access } from '@domains/access/access.js';
import { teamAccess } from '@domains/access/team.js';
import { GithubUserError } from '@platform/github/github-as-user.js';
import { loadRepos } from '@platform/config/repos.js';
import { handleDashboard } from './dashboard.js';
import { handleGithubWebhook } from '../webhooks/github.js';
import { GITHUB_WEBHOOK_PATHS } from './public.js';
import { serveStatic, staticAsk, WEB_ROOT } from './static.js';
import { connectedGithubToken } from '@domains/access/my-accounts.js';
import { handleLocalAuth, localHostAllowed, localOriginAllowed, type PersonalAuth } from './local-login.js';

// What the tailnet listener serves (#65): the whole API under /api and the
// web app (src/apps/dashboard/public/) everywhere else. Only the tailnet reaches it — it
// listens on 127.0.0.1 and `tailscale serve` publishes it — and on top of
// that, everything but the login asks for a GitHub session.

// Inline style attributes are allowed (the app sets widths and colors with
// them); scripts only from the app's own files.
const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://avatars.githubusercontent.com; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
};

const REJECTED_LOG_MS = 3_600_000;

type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

// The repos a session sees (access/access.ts), from repos.json.
type AccessOf = (session: Session) => Promise<Access>;

export interface TailnetOptions {
  github?: GithubOAuth;
  webRoot?: string;
  access?: AccessOf;
  ledger?: TokenLedger;
  sessions?: SessionStore;
  // Personal mode (#503): only this machine, and a link instead of the OAuth App (local-login.ts).
  personal?: PersonalAuth;
}

export function createTailnetHandler(auth: AuthConfig, options: TailnetOptions = {}): Handler {
  const root = options.webRoot ?? WEB_ROOT;
  // The sessions on the server (sessions.ts), each read at most every few
  // seconds: a page makes several requests at once.
  const sessions = cachedSessions(options.sessions ?? sessionStore);
  // The tokens handed out, in the database (tokens.ts).
  const ledger = options.ledger ?? (options.personal ? undefined : dbLedger(auth, options.github ?? githubOAuth));
  const personal = options.personal;
  // A dead token fails every request the page makes until they log in: logged once an hour.
  const rejectedAt = new Map<string, number>();
  // The team in Ajustes (#174, access/team.ts) on top of GitHub's answer: its admins, hidden repos and permissions.
  const accessOf: AccessOf = options.access ?? (async (session) => teamAccess(session, await loadRepos()));
  // At login, past the lists: an admin, or someone with a repo to see.
  const canEnter = async (login: string, token: string) => {
    const access = await accessOf({ login, token });
    return access.admin || access.repos.length > 0;
  };
  return async (req, res) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    const method = req.method ?? 'GET';

    if (personal && !localHostAllowed(req, auth)) {
      res.writeHead(403).end();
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
        : await handleAuth(req, res, path, auth, options.github, canEnter, ledger, sessions);
      if (authed) return;
      const session = await readSession(req, auth, sessions);
      // In personal mode (#503) it says it's entered by a link, not with GitHub.
      const unauthorized = (error: string) =>
        res
          .writeHead(401, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
          .end(JSON.stringify({ error, ...(personal ? { entry: 'link' } : {}) }));
      if (!session) {
        unauthorized('sin sesión');
        return;
      }
      // Which repos it sees (#106): every request, so someone taken off a
      // repo on GitHub stops seeing it within the cache's minutes. With none
      // left, it's as good as no session: the page asks to log in, and the
      // login says why it can't.
      let access: Access;
      try {
        access = await accessOf(session);
      } catch (error) {
        if (error instanceof GithubUserError) {
          if (error.relogin && Date.now() - (rejectedAt.get(session.login) ?? 0) > REJECTED_LOG_MS) {
            rejectedAt.set(session.login, Date.now());
            authLog(`GitHub ya no acepta el token de ${session.login}`);
          }
          // A token GitHub no longer takes ends the session on the server too.
          if (error.relogin) await sessions.remove(session.sid).catch((e) => log.error(`tablero: no se pudo borrar la sesión de ${session.login}`, e));
          unauthorized(error.message);
          return;
        }
        throw error;
      }
      if (!access.admin && access.repos.length === 0) {
        unauthorized('tu usuario de GitHub ya no puede ver ningún repositorio de este tablero');
        return;
      }
      // What it does on GitHub as the person goes with the account they
      // connected in «Mis cuentas» (#617), if they did; else with the token
      // their login left.
      const own = await connectedGithubToken(session.login).catch((error: unknown) => {
        log.error(`tablero: no se pudo leer la cuenta de GitHub conectada de ${session.login}`, error);
        return null;
      });
      if (await handleDashboard(req, res, path, own ? { ...session, token: own } : session, access)) return;
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'no existe' }));
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }
    await serveStatic(path, res, root, staticAsk(req));
  };
}
