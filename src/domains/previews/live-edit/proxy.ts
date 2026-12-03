import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { connect } from 'node:net';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { log } from '@platform/logger.js';
import { LiveRefused, type LiveSession } from './session.js';
import type { LivePick, LiveRole } from './types.js';

// The proxy in front of a preview's dev server while a live session is open
// (#752). The preview's public port points here instead of at the app
// (daemon.ts); everything goes through to the app as it came, the hot
// reload's websocket included, except:
//
//   /__ronin/enter?t=…  the link of one use the dashboard makes: spent, it
//                       leaves a cookie of this session and goes to the app.
//   /__ronin/…          the chat (its page, built by Vite into
//                       dist/public/live) and its API, only with that cookie.
//
// With the cookie, the app's HTML pages get one script (loader.js), which
// puts the chat in an iframe over the page and lets the person point at an
// element. Without it, the preview is what it always was. The cookie is
// HttpOnly and never reaches the app: it's taken out of every request.

export const COOKIE = '__ronin_live';
const PREFIX = '/__ronin/';
const MAX_BODY = 64 * 1024;
const HERE = dirname(fileURLToPath(import.meta.url));
// dist/domains/previews/live-edit, or src/domains/previews/live-edit with tsx.
export const LIVE_WEB_ROOT = join(resolve(HERE, '..', '..', '..', '..'), 'dist', 'public', 'live');

export interface Viewer {
  login: string;
  role: LiveRole;
}

export interface LiveProxyOptions {
  // Where the app listens, in loopback.
  target: number;
  session: LiveSession;
  // Spends a link's token: who it was for, or null.
  enter: (token: string) => Promise<Viewer | null>;
  // Something happened in the chat: the session is alive.
  touch?: () => void;
  // What the API sends in X-Ronin-Control to finish or discard the session
  // from the dashboard (/__ronin/control/…), in the loopback both share.
  control?: string;
  webRoot?: string;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

export function cookieValue(header: string | undefined, name = COOKIE): string | null {
  for (const part of (header ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }

  return null;
}

// The Cookie header without ours: what the app gets.
export function withoutOurCookie(header: string | undefined): string | undefined {
  if (!header) return header;
  const kept = header
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part && !part.startsWith(`${COOKIE}=`));

  return kept.length ? kept.join('; ') : undefined;
}

// The loader's tag, before </body> (or </html>, or at the end).
export function injectLoader(html: string): string {
  const tag = `<script src="${PREFIX}loader.js" defer></script>`;
  const at = html.search(/<\/body>/i);
  if (at !== -1) return html.slice(0, at) + tag + html.slice(at);
  const end = html.search(/<\/html>/i);

  return end !== -1 ? html.slice(0, end) + tag + html.slice(end) : html + tag;
}

export function createLiveProxy(opts: LiveProxyOptions): Server {
  const viewers = new Map<string, Viewer>();
  const webRoot = opts.webRoot ?? LIVE_WEB_ROOT;
  const viewerOf = (req: IncomingMessage) => {
    const key = cookieValue(req.headers.cookie);
    return key ? (viewers.get(key) ?? null) : null;
  };

  const server = createServer((req, res) => {
    const handle = async () => {
      const url = new URL(req.url ?? '/', 'http://preview');
      if (url.pathname.startsWith(PREFIX)) {
        await ours(req, res, url);
        return;
      }
      forward(req, res, viewerOf(req) !== null);
    };
    handle().catch((error) => {
      log.error(`sesión en vivo: falló ${req.method} ${req.url}`, error);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });

  // The hot reload's websocket (and any other): straight through, without our cookie.
  server.on('upgrade', (req, socket, head) => {
    const app = connect(opts.target, '127.0.0.1', () => {
      const headers = { ...req.headers, cookie: withoutOurCookie(req.headers.cookie) };
      const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
      for (const [key, value] of Object.entries(headers)) {
        if (value === undefined) continue;
        for (const v of Array.isArray(value) ? value : [value]) lines.push(`${key}: ${v}`);
      }
      app.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (head.length) app.write(head);
      socket.pipe(app).pipe(socket);
    });
    const end = () => {
      socket.destroy();
      app.destroy();
    };
    app.on('error', end);
    socket.on('error', end);
  });

  async function ours(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const path = url.pathname.slice(PREFIX.length);
    if (path.startsWith('control/')) {
      await control(req, res, path.slice('control/'.length));
      return;
    }
    if (path === 'enter') {
      const viewer = await opts.enter(url.searchParams.get('t') ?? '');
      if (!viewer) {
        page(res, 403, 'El enlace ya se usó o venció. Vuelve a abrir la preview desde el tablero.');
        return;
      }
      const key = randomBytes(24).toString('base64url');
      viewers.set(key, viewer);
      const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      res.writeHead(302, {
        Location: samePath(url.searchParams.get('next')),
        'Set-Cookie': `${COOKIE}=${key}; Path=/; HttpOnly; SameSite=Lax${secure}`,
        'Cache-Control': 'no-store',
      });
      res.end();
      return;
    }

    const viewer = viewerOf(req);
    if (!viewer) {
      page(res, 403, 'Esta preview no tiene una sesión en vivo abierta para ti. Ábrela desde el tablero.');
      return;
    }
    if (path === 'loader.js') {
      file(res, join(webRoot, 'loader.js'));
      return;
    }
    if (path === 'chat' || path === 'chat/') {
      file(res, join(webRoot, 'index.html'));
      return;
    }
    if (path.startsWith('assets/')) {
      file(res, join(webRoot, path));
      return;
    }
    // The dashboard's own fonts, not a copy.
    if (path.startsWith('fonts/')) {
      file(res, join(webRoot, '..', 'dashboard', path), join(webRoot, '..', 'dashboard', 'fonts'));
      return;
    }
    if (path.startsWith('api/')) {
      await api(req, res, path.slice('api/'.length), viewer);
      return;
    }
    res.writeHead(404).end();
  }

  async function api(req: IncomingMessage, res: ServerResponse, path: string, viewer: Viewer): Promise<void> {
    const { session } = opts;
    if (req.method === 'GET' && path === 'state') {
      json(res, 200, session.view(viewer.role));
      return;
    }
    if (req.method === 'GET' && path === 'events') {
      events(req, res, viewer);
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405).end();
      return;
    }
    // A cross-site form can't set this header, nor a page of another origin
    // without a preflight this server never answers.
    if (req.headers['x-ronin-live'] !== '1') {
      json(res, 403, { error: 'falta la cabecera de la sesión' });
      return;
    }
    if (viewer.role !== 'owner') {
      json(res, 403, { error: `solo ${session.view('viewer').owner} pide cambios en esta sesión` });
      return;
    }

    const body = await readJson(req);
    opts.touch?.();
    session.touch();
    try {
      switch (path) {
        case 'ask':
          await session.ask({
            text: String(body.text ?? ''),
            pick: pickOf(body.pick),
            ...(typeof body.page === 'string' ? { page: body.page.slice(0, 500) } : {}),
          });
          break;
        case 'stop':
          session.stop();
          break;
        case 'undo':
          await session.undo();
          break;
        case 'finish':
          await session.finish({ message: String(body.message ?? ''), amend: body.amend === true });
          break;
        case 'discard':
          await session.discard();
          break;
        case 'here':
          break;
        default:
          res.writeHead(404).end();
          return;
      }
    } catch (error) {
      if (error instanceof LiveRefused) {
        json(res, 409, { error: error.message });
        return;
      }
      throw error;
    }
    json(res, 200, session.view(viewer.role));
  }

  // The dashboard, on behalf of the session's owner (routes.ts checked who
  // asks): only with the control token, never from a browser.
  async function control(req: IncomingMessage, res: ServerResponse, action: string): Promise<void> {
    const given = Buffer.from(String(req.headers['x-ronin-control'] ?? ''));
    const want = Buffer.from(opts.control ?? '');
    if (req.method !== 'POST' || !opts.control || given.length !== want.length || !timingSafeEqual(given, want)) {
      res.writeHead(403).end();
      return;
    }
    const body = await readJson(req);
    try {
      if (action === 'finish') await opts.session.finish({ message: String(body.message ?? ''), amend: body.amend === true });
      else if (action === 'discard') await opts.session.discard();
      // An administrator closes it, keeping what's pending.
      else if (action === 'close') await opts.session.keep('closed', typeof body.by === 'string' ? body.by.slice(0, 100) : undefined);
      else {
        res.writeHead(404).end();
        return;
      }
    } catch (error) {
      if (error instanceof LiveRefused) {
        json(res, 409, { error: error.message });
        return;
      }
      throw error;
    }
    json(res, 200, opts.session.view('owner'));
  }

  // The session's view every time it changes, and a comment now and then so
  // no proxy on the way takes the stream for dead.
  function events(req: IncomingMessage, res: ServerResponse, viewer: Viewer): void {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    const send = () => res.write(`data: ${JSON.stringify(opts.session.view(viewer.role))}\n\n`);
    send();
    const off = opts.session.onChange(send);
    const beat = setInterval(() => res.write(': sigue\n\n'), 15_000);
    req.on('close', () => {
      off();
      clearInterval(beat);
    });
  }

  function forward(req: IncomingMessage, res: ServerResponse, inject: boolean): void {
    const headers = { ...req.headers, cookie: withoutOurCookie(req.headers.cookie) };
    if (headers.cookie === undefined) delete headers.cookie;
    // A page the chat goes into comes uncompressed, to put the script in.
    const page = inject && req.method === 'GET' && wantsPage(req);
    if (page) headers['accept-encoding'] = 'identity';

    const upstream = httpRequest({ host: '127.0.0.1', port: opts.target, method: req.method, path: req.url, headers }, (app) => {
      const type = String(app.headers['content-type'] ?? '');
      if (!page || !type.includes('text/html') || app.headers['content-encoding']) {
        res.writeHead(app.statusCode ?? 502, app.headers);
        app.pipe(res);
        return;
      }
      const chunks: Buffer[] = [];
      app.on('data', (chunk: Buffer) => chunks.push(chunk));
      app.on('end', () => {
        const html = injectLoader(Buffer.concat(chunks).toString('utf8'));
        const out = { ...app.headers };
        delete out['content-length'];
        delete out['transfer-encoding'];
        res.writeHead(app.statusCode ?? 200, { ...out, 'content-length': Buffer.byteLength(html) });
        res.end(html);
      });
    });
    upstream.on('error', (error) => {
      if (!res.headersSent) page ? pageError(res) : res.writeHead(502);
      res.end();
      log.info(`sesión en vivo: la aplicación no respondió ${req.method} ${req.url}: ${error.message}`);
    });
    req.pipe(upstream);
  }

  function file(res: ServerResponse, path: string, within = webRoot): void {
    const full = normalize(path);
    if (!full.startsWith(normalize(within) + sep) || !existsSync(full)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[extname(full)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(readFileSync(full));
  }

  return server;
}

// Where to go after entering: a path of this preview, never another site.
export function samePath(next: string | null): string {
  return next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') ? next : '/';
}

function wantsPage(req: IncomingMessage): boolean {
  const dest = req.headers['sec-fetch-dest'];
  if (dest) return dest === 'document';

  return String(req.headers.accept ?? '').includes('text/html');
}

function pickOf(value: unknown): LivePick | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const text = (key: string, max = 300) => (typeof v[key] === 'string' && v[key] ? String(v[key]).slice(0, max) : undefined);
  const label = text('label');
  if (!label) return null;
  const selector = text('selector', 500);
  const component = text('component');
  const file = text('file', 500);

  return { label, ...(selector ? { selector } : {}), ...(component ? { component } : {}), ...(file ? { file } : {}) };
}

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolveBody) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BODY) chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        resolveBody(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        resolveBody({});
      }
    });
  });
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function page(res: ServerResponse, status: number, text: string): void {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(`<!doctype html><meta charset="utf-8"><title>ronin</title><body style="font:15px system-ui;padding:32px;color:#1c2236">${text}</body>`);
}

function pageError(res: ServerResponse): void {
  page(res, 502, 'La aplicación no respondió. Si el dev server se está reiniciando, vuelve a cargar en unos segundos.');
}
