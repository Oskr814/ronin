import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acceptedEncoding, compress, compressible, MIN_COMPRESS_BYTES, type Encoding } from '@platform/http/compress.js';

// The static files of the server's two web apps, as Vite builds them
// (`pnpm build`) into dist/public/: the dashboard (apps/dashboard, served by
// tailnet.ts) and the request portal (apps/portal, by portal.ts). From dist/
// whether the server runs built or with tsx (`pnpm server`): to work on a
// page, rebuild it, or `pnpm portal:dev` for the portal.
const HERE = dirname(fileURLToPath(import.meta.url));
// dist/apps/api/http, or src/apps/api/http with tsx.
const ROOT = resolve(HERE, '..', '..', '..', '..');
const PUBLIC = join(ROOT, 'dist', 'public');
export const WEB_ROOT = join(PUBLIC, 'dashboard');
export const PORTAL_WEB_ROOT = join(PUBLIC, 'portal');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

// Cloudflare, in front of the public listener, gives the JS and CSS its own
// browser cache time (4 hours) over our no-cache: after a deploy, a browser
// would keep running the old ones. So the index.html names each with its
// content's hash (`/portal.js?v=1a2b3c4d5e`): a change is a new URL. The
// HTML itself isn't cached.
const versions = new Map<string, { mtimeMs: number; v: string }>();

function version(file: string): string {
  const { mtimeMs } = statSync(file);
  const cached = versions.get(file);
  if (cached?.mtimeMs === mtimeMs) return cached.v;
  const v = createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 10);
  versions.set(file, { mtimeMs, v });
  return v;
}

// What Vite names by its content's hash (assets/<name>-<hash>.js): the
// dashboard's JS and its pages (#504), the portal's. Already a new URL with
// each change, so it's left as it is: the dashboard's pages import its JS by
// that very URL, and with a `?v=` the browser would load it twice.
const HASHED = /(?:^|[\\/])assets[\\/][^\\/]+-[\w-]{8}\.js$/;

export function withVersions(html: string, root: string): string {
  return html.replace(/(href|src)="\/([\w./-]+\.(?:js|css))"/g, (whole, attr: string, path: string) => {
    const file = resolve(root, path);
    if (!file.startsWith(root + sep) || !existsSync(file) || HASHED.test(path)) return whole;
    return `${attr}="/${path}?v=${version(file)}"`;
  });
}

// A file under root, or the app's index.html for an app route (a path with
// no extension: /<owner>/<repo>/issues/<n>, /contrasena); anything else is a 404, and nothing
// outside root is ever served. A release's tag in the path isn't an extension:
// /novedades/<owner>/<repo>/v1.13.119 ends in ".119" (#462) — a file's
// extension starts with a letter.
const fileExtension = (path: string) => /^\.[a-z]/i.test(extname(path));

// What the request says that changes the answer: the encodings the browser
// takes, and the version it asks for (`?v=`, withVersions).
export interface StaticAsk {
  acceptEncoding?: string | string[];
  version?: string | null;
}

export const staticAsk = (req: IncomingMessage): StaticAsk => ({
  acceptEncoding: req.headers['accept-encoding'],
  version: new URL(req.url ?? '/', 'http://localhost').searchParams.get('v'),
});

// Each file compressed once per version and encoding, at the best level
// (#504): the dashboard's JS is the same for everyone until the next deploy.
const compressed = new Map<string, { mtimeMs: number; body: Promise<Buffer> }>();

function compressedFile(file: string, raw: Buffer, encoding: Encoding): Promise<Buffer> {
  const key = `${file}\0${encoding}`;
  const { mtimeMs } = statSync(file);
  const kept = compressed.get(key);
  if (kept?.mtimeMs === mtimeMs) return kept.body;
  const body = compress(raw, encoding, 'best');
  compressed.set(key, { mtimeMs, body });
  body.catch(() => compressed.delete(key));
  return body;
}

// A year, and never asked again: a JS or CSS asked for by its current
// version (#504), and what's named by its hash. A new build is a new `?v=`,
// and new names. Anything else, including the
// HTML that names the versions, is asked again every time.
const FOREVER = 'public, max-age=31536000, immutable';

export async function serveStatic(path: string, res: ServerResponse, root: string, ask: StaticAsk = {}): Promise<void> {
  let file: string;
  try {
    file = resolve(root, `.${decodeURIComponent(path)}`);
  } catch {
    res.writeHead(400).end();
    return;
  }
  if (file !== root && !file.startsWith(root + sep)) {
    res.writeHead(404).end();
    return;
  }
  if (!existsSync(file) || !statSync(file).isFile()) {
    if (fileExtension(path)) {
      res.writeHead(404).end();
      return;
    }
    file = join(root, 'index.html');
  }
  const html = extname(file) === '.html';
  const type = MIME[extname(file)] ?? 'application/octet-stream';
  const versioned = (!html && /\.(js|css)$/.test(file) && Boolean(ask.version) && ask.version === version(file)) || HASHED.test(file);
  const headers: Record<string, string> = { 'Content-Type': type, 'Cache-Control': versioned ? FOREVER : 'no-cache' };
  const raw = html ? Buffer.from(withVersions(readFileSync(file, 'utf8'), root)) : readFileSync(file);
  if (!compressible(type)) {
    res.writeHead(200, headers).end(raw);
    return;
  }
  headers.Vary = 'Accept-Encoding';
  const encoding = raw.length >= MIN_COMPRESS_BYTES ? acceptedEncoding(ask.acceptEncoding) : null;
  if (!encoding) {
    res.writeHead(200, headers).end(raw);
    return;
  }
  // The HTML is made on each request (its versions), so it's compressed fast.
  const body = html ? await compress(raw, encoding) : await compressedFile(file, raw, encoding);
  res.writeHead(200, { ...headers, 'Content-Encoding': encoding }).end(body);
}
