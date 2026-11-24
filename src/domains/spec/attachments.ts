import { randomBytes } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { config } from '@platform/config/config.js';
import type { SpecAttachment } from './store.js';

// What the team attaches to a message of a spec's conversation (#772):
// kept in ronin's data, outside every checkout, and handed to the agent by
// path. Images, PDF and text the agent can read; up to MAX_FILES per
// message, MAX_BYTES each.

export const MAX_FILES = 5;
export const MAX_BYTES = 10 * 1024 * 1024;

const TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.pdf': 'application/pdf',
  '.md': 'text/markdown',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.json': 'application/json',
};

export const ACCEPTED = Object.keys(TYPES);

export class AttachmentRefused extends Error {}

export interface Upload {
  name: string;
  size: number;
  bytes: () => Promise<ArrayBuffer>;
}

// A name that's safe as a file's: its extension kept, the rest plain.
export function safeName(name: string): string {
  const ext = extname(name).toLowerCase();
  const stem = name
    .slice(0, name.length - ext.length)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+|-+$/g, '')
    .slice(0, 60);

  return `${stem || 'archivo'}${ext}`;
}

// Why these files can't go, or null: how many, their type and their size.
export function refusalOf(files: Array<Pick<Upload, 'name' | 'size'>>): string | null {
  if (files.length > MAX_FILES) return `Se adjuntan hasta ${MAX_FILES} archivos por mensaje.`;
  for (const f of files) {
    if (!TYPES[extname(f.name).toLowerCase()]) return `«${f.name}» no se puede adjuntar: se aceptan ${ACCEPTED.join(', ')}.`;
    if (f.size > MAX_BYTES) return `«${f.name}» pesa más de ${MAX_BYTES / 1024 / 1024} MB.`;
  }

  return null;
}

export const sessionAttachmentsDir = (sessionId: string) => join(config.specAttachmentsDir, sessionId);

// The files, kept for the session: what goes in its message.
export async function keepAttachments(sessionId: string, files: Upload[]): Promise<SpecAttachment[]> {
  const refused = refusalOf(files);
  if (refused) throw new AttachmentRefused(refused);
  if (!files.length) return [];

  const dir = sessionAttachmentsDir(sessionId);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const kept: SpecAttachment[] = [];
  for (const f of files) {
    const name = safeName(f.name);
    const path = join(dir, `${randomBytes(4).toString('hex')}-${name}`);
    const bytes = Buffer.from(await f.bytes());
    // The size the browser said isn't the one that counts.
    if (bytes.length > MAX_BYTES) throw new AttachmentRefused(`«${f.name}» pesa más de ${MAX_BYTES / 1024 / 1024} MB.`);
    await writeFile(path, bytes, { mode: 0o600 });
    kept.push({ name, type: TYPES[extname(name).toLowerCase()]!, size: bytes.length, path });
  }

  return kept;
}

export async function dropAttachments(sessionId: string): Promise<void> {
  await rm(sessionAttachmentsDir(sessionId), { recursive: true, force: true });
}
