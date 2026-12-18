import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

// What a person attaches to a message of a conversation with ronin (#772):
// kept in ronin's data, outside every checkout, and handed to the agent by
// path. Images, PDF and text the agent can read; up to MAX_FILES per
// message, MAX_BYTES each. Each conversation says its directory.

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

export interface Attachment {
  name: string;
  type: string;
  size: number;
  // Where it's kept, in ronin's data: never shown to the dashboard.
  path: string;
}

export interface Upload {
  name: string;
  size: number;
  bytes: () => Promise<ArrayBuffer>;
}

export class AttachmentRefused extends Error {
  constructor(
    message: string,
    readonly why: 'type' | 'size' = 'size',
  ) {
    super(message);
  }
}

// A name that's safe as a file's: its extension kept, the rest plain.
export function safeName(name: string): string {
  const ext = extname(name).toLowerCase();
  const stem = name
    .slice(0, name.length - ext.length)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+|-+$/g, '')
    .slice(0, 60);

  return `${stem || 'archivo'}${ext}`;
}

// Why these files can't go, or null: how many, their type and their size.
export const refusalOf = (files: Array<Pick<Upload, 'name' | 'size'>>): string | null => refused(files)?.message ?? null;

// The same, with which of them it is: too much, or a type that isn't taken (#1079).
export function refused(files: Array<Pick<Upload, 'name' | 'size'>>): AttachmentRefused | null {
  if (files.length > MAX_FILES) return new AttachmentRefused(`Se adjuntan hasta ${MAX_FILES} archivos por mensaje.`);
  for (const f of files) {
    if (!TYPES[extname(f.name).toLowerCase()]) return new AttachmentRefused(`«${f.name}» no se puede adjuntar: se aceptan ${ACCEPTED.join(', ')}.`, 'type');
    if (f.size > MAX_BYTES) return new AttachmentRefused(`«${f.name}» pesa más de ${MAX_BYTES / 1024 / 1024} MB.`);
  }

  return null;
}

// The files, kept in the conversation's directory: what goes in its message.
export async function keepFiles(dir: string, files: Upload[]): Promise<Attachment[]> {
  const why = refused(files);
  if (why) throw why;
  if (!files.length) return [];

  await mkdir(dir, { recursive: true, mode: 0o700 });
  const kept: Attachment[] = [];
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
