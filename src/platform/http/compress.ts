import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';

// What the server sends, compressed (#504). Over the tailnet nothing in
// front of the dashboard compresses (`tailscale serve` passes it as it is),
// so its JS went out at 782 KB instead of 232, and every snapshot, every
// PR's files, whole. The portal has Cloudflare in front, which does it for
// its API; its static files go through here too.

export type Encoding = 'br' | 'gzip';

// Smaller than this, compressing saves less than it costs.
export const MIN_COMPRESS_BYTES = 1024;

// Text, JSON, JS, SVG; never a stream of events, which goes out as it comes.
export const compressible = (type: string): boolean =>
  /^(text\/|application\/(json|javascript|xml)|image\/svg\+xml)/.test(type) && !type.startsWith('text/event-stream');

// The best one the browser takes, by Accept-Encoding: brotli, then gzip.
// `q=0` refuses one, and `*` stands for those not named.
export function acceptedEncoding(header: string | string[] | undefined): Encoding | null {
  const offered = new Map<string, number>();
  for (const part of [header ?? ''].flat().join(',').split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    if (!name) continue;
    const q = params.map((p) => /^\s*q=([\d.]+)\s*$/.exec(p)?.[1]).find(Boolean);
    offered.set(name, q === undefined ? 1 : Number(q));
  }
  for (const encoding of ['br', 'gzip'] as const) {
    const q = offered.get(encoding) ?? offered.get('*');
    if (q !== undefined && q > 0) return encoding;
  }
  return null;
}

const brotli = promisify(brotliCompress);
const gzipped = promisify(gzip);

// Off the event loop (zlib's threads). `fast` for what's made on each
// request (the API's JSON), `best` for what's made once and kept (the
// static files, each version once).
export function compress(body: Buffer, encoding: Encoding, effort: 'fast' | 'best' = 'fast'): Promise<Buffer> {
  if (encoding === 'gzip') return gzipped(body, { level: effort === 'fast' ? 6 : 9 });
  return brotli(body, {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: effort === 'fast' ? 4 : 9,
      [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
      [constants.BROTLI_PARAM_SIZE_HINT]: body.length,
    },
  });
}

// "Accept-Encoding" added to a Vary that may already name others.
export const varyOnEncoding = (vary: string | string[] | undefined): string => {
  const names = [vary ?? '']
    .flat()
    .join(',')
    .split(',')
    .map((n) => n.trim())
    .filter(Boolean);
  return names.some((n) => n.toLowerCase() === 'accept-encoding') ? names.join(', ') : [...names, 'Accept-Encoding'].join(', ');
};
