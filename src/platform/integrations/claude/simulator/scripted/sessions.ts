import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The skill of each live session of the scripted claude: the mark «Usa la
// skill ronin:…» comes only in a conversation's first turn, and a process
// that resumes the session (`--resume <id>`) doesn't get it again. Kept in
// the temporary directory, as claude keeps its sessions out of the checkout.
// With the skill, where it writes (the spec's folder), when it knows.

interface Session {
  skill: string;
  dir?: string;
}

const fileOf = (sessionId: string) => join(tmpdir(), 'scripted-claude', `${sessionId.replace(/[^\w-]/g, '_')}.json`);

function read(sessionId: string): Session | null {
  const file = fileOf(sessionId);
  if (!existsSync(file)) return null;

  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Session;
  } catch {
    return null;
  }
}

export function rememberSkill(sessionId: string, skill: string, dir?: string): void {
  const file = fileOf(sessionId);
  mkdirSync(join(file, '..'), { recursive: true });

  writeFileSync(file, JSON.stringify({ skill, ...(dir ? { dir } : {}) }));
}

export function skillOfSession(sessionId: string): string | null {
  return read(sessionId)?.skill ?? null;
}

export function dirOfSession(sessionId: string): string | null {
  return read(sessionId)?.dir ?? null;
}
