import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { Hono } from 'hono';
import { config } from '@platform/config/config.js';
import type { DashboardEnv } from '@domains/access/types.js';

// Images in a comment the CSP will not load (Sonar badges, and any host
// listed in DASHBOARD_MD_IMAGE_HOSTS): the page asks here, with a session,
// and ronin fetches them. The browser never talks to those hosts.

const BUILTIN = ['sonarsource.github.io', 'sonarcloud.io'];
const TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/x-icon', 'image/vnd.microsoft.icon']);
const MAX_BYTES = 512_000;
const TIMEOUT_MS = 5_000;
const MAX_REDIRECTS = 3;

export function mdImageHosts(extra = config.dashboard?.mdImageHosts ?? []): string[] {
  return [...new Set([...BUILTIN, ...extra].map((h) => h.toLowerCase()))];
}

export function allowedHost(host: string, hosts = mdImageHosts()): boolean {
  const h = host.toLowerCase();

  return hosts.some((allowed) => h === allowed || h.endsWith(`.${allowed}`));
}

function privateIp(ip: string): boolean {
  const v4 = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(v4);

  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];

    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }

  const v6 = ip.toLowerCase();

  return v6 === '::1' || v6 === '::' || v6.startsWith('fe80:') || v6.startsWith('fc') || v6.startsWith('fd');
}

export async function publicHost(host: string): Promise<boolean> {
  if (isIP(host)) return !privateIp(host);

  const addrs = await lookup(host, { all: true });

  return addrs.length > 0 && addrs.every((a) => !privateIp(a.address));
}

export function imageUrl(raw: string, hosts = mdImageHosts()): URL | null {
  let url: URL;

  try {
    url = new URL(raw);
  } catch {
    return null;
  }

  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return null;
  if (!allowedHost(url.hostname, hosts)) return null;

  return url;
}

async function readImage(url: URL, hops = 0): Promise<{ data: Uint8Array<ArrayBuffer>; type: string } | null> {
  if (hops > MAX_REDIRECTS) return null;
  if (!(await publicHost(url.hostname))) return null;

  const res = await fetch(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { Accept: 'image/*' } });

  if (res.status >= 300 && res.status < 400) {
    const next = res.headers.get('location');
    const dest = next ? imageUrl(new URL(next, url).toString()) : null;

    return dest ? readImage(dest, hops + 1) : null;
  }

  if (!res.ok) return null;

  const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (!TYPES.has(type)) return null;

  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.byteLength === 0 || buf.byteLength > MAX_BYTES) return null;

  return { data: buf, type };
}

export function mdImageRoutes() {
  return new Hono<DashboardEnv>().get('/', async (c) => {
    const url = imageUrl(c.req.query('url') ?? '');
    const image = url ? await readImage(url).catch(() => null) : null;
    if (!image) return c.json({ error: 'no existe esa imagen' }, 404);

    return c.body(image.data, 200, { 'Content-Type': image.type, 'Cache-Control': 'private, max-age=3600' });
  });
}
