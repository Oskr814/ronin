import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { config } from '@platform/config/config.js';
import { log } from '@platform/logger.js';

// An update's screenshots (#462), as the old changelog showed them: the
// images of each change's PR, downloaded with ronin's token (they're private
// on GitHub) into ronin's data dir, where the portal serves them behind its
// session. Only GitHub's own addresses, of this repo; only images; only so
// big. The «before» of an exploration finding stays out: it shows the
// problem, not what the update brings.

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_IMAGES_PER_ITEM = 4;
const TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
export const IMAGE_TYPES: Record<string, string> = Object.fromEntries(Object.entries(TYPES).map(([type, ext]) => [ext, type]));

// Where to ask for an image the agent found, with what: null when it isn't
// one of GitHub's addresses for this repo, or it's a «before».
export function imageSource(raw: string, repo: string): { url: string; auth: boolean; accept?: string } | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  // GitHub's web: github.com, or where the installation points it (http, a
  // simulator). config.ts already checked that it parses.
  const web = new URL(config.githubWebUrl);
  if ((url.protocol !== 'https:' && url.origin !== web.origin) || /\/antes-\d+\.[a-z]+$/i.test(url.pathname)) return null;
  const [owner, name] = repo.split('/');
  // An image uploaded to the PR's description or a comment.
  if (url.host === web.host && /^\/user-attachments\/assets\/[\w-]+$/.test(url.pathname)) return { url: url.href, auth: true };
  // A signed link GitHub already gave: it carries its own access.
  if (url.hostname === 'private-user-images.githubusercontent.com') return { url: url.href, auth: false };
  // A file of the repo (the evidence branch): through the API, in raw.
  const blob = url.host === web.host ? /^\/([^/]+)\/([^/]+)\/(?:blob|raw)\/([^/]+)\/(.+)$/.exec(url.pathname) : null;
  const rawFile = url.hostname === 'raw.githubusercontent.com' ? /^\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/.exec(url.pathname) : null;
  const m = blob ?? rawFile;
  if (m && m[1].toLowerCase() === owner.toLowerCase() && m[2].toLowerCase() === name.toLowerCase()) {
    return {
      url: `${config.githubApiUrl}/repos/${owner}/${name}/contents/${m[4]}?ref=${encodeURIComponent(m[3])}`,
      auth: true,
      accept: 'application/vnd.github.raw',
    };
  }
  return null;
}

// Downloads one: its file name in `dir`, or null if it isn't an image that
// can be fetched (the update goes on without it).
export async function downloadImage(raw: string, repo: string, dir: string, name: string): Promise<string | null> {
  const source = imageSource(raw, repo);
  if (!source) return null;
  try {
    const res = await fetch(source.url, {
      headers: { ...(source.auth ? { Authorization: `Bearer ${config.githubToken}` } : {}), ...(source.accept ? { Accept: source.accept } : {}) },
      redirect: 'follow',
    });
    const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    const ext = TYPES[type] ?? (source.accept ? TYPES[`image/${raw.split('.').pop()?.split('?')[0].toLowerCase().replace('jpg', 'jpeg')}`] : undefined);
    if (!res.ok || !ext) return null;
    if (Number(res.headers.get('content-length') ?? 0) > MAX_IMAGE_BYTES) return null;
    const body = Buffer.from(await res.arrayBuffer());
    if (body.length > MAX_IMAGE_BYTES) return null;
    await mkdir(dir, { recursive: true });
    const file = `${name}.${ext}`;
    await writeFile(join(dir, file), body);
    return file;
  } catch (error) {
    log.error(`novedades: no se pudo bajar una captura de ${repo}`, error);
    return null;
  }
}
