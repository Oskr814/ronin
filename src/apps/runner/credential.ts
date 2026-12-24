import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// What this machine keeps (#1340): where the central node is and its own
// credential for it. Nothing of the workspace's.

export interface Credential {
  url: string;
  secret: string;
}

const fileOf = (dir: string) => join(dir, 'runner.json');

export async function readCredential(dir: string): Promise<Credential | null> {
  const text = await readFile(fileOf(dir), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });

  return text === null ? null : (JSON.parse(text) as Credential);
}

export async function saveCredential(dir: string, credential: Credential): Promise<void> {
  await mkdir(dir, { recursive: true });
  const tmp = `${fileOf(dir)}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(credential), { mode: 0o600 });
  await rename(tmp, fileOf(dir));
}

// The central node's address: with https, since credentials go through it;
// http only to this same machine, to try it.
export function centralUrl(text: string): string {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error('Esa dirección no sirve: es la del tablero, como https://<host>.<tailnet>.ts.net:8443');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error('La dirección del nodo central va con https://');

  return url.origin;
}
