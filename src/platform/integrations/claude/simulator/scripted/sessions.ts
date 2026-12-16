import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// The skill of each live session of the scripted claude: the mark «Usa la
// skill ronin:…» comes only in a conversation's first turn, and a process
// that resumes the session (`--resume <id>`) doesn't get it again. The
// process keeps it in memory for as long as it lives; on disk only for a
// process that resumes the session, where claude keeps its sessions: in the
// config dir of the user that runs it ($CLAUDE_CONFIG_DIR, or ~/.claude),
// never in a directory shared by the agents' users. With the skill, where it
// writes (the spec's folder), when it knows.

interface Session {
  skill: string;
  dir?: string;
}

const known = new Map<string, Session>();

const configDir = () => process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');

const fileOf = (sessionId: string) => join(configDir(), 'scripted-claude', `${sessionId.replace(/[^\w-]/g, '_')}.json`);

function read(sessionId: string): Session | null {
  const kept = known.get(sessionId);
  if (kept) return kept;

  const file = fileOf(sessionId);
  if (!existsSync(file)) return null;

  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Session;
  } catch {
    return null;
  }
}

// In memory always; throws only when the file for a later process can't be written.
export function rememberSkill(sessionId: string, skill: string, dir?: string): void {
  const session = { skill, ...(dir ? { dir } : {}) };
  known.set(sessionId, session);

  const file = fileOf(sessionId);
  mkdirSync(join(file, '..'), { recursive: true, mode: 0o700 });

  writeFileSync(file, JSON.stringify(session));
}

export function skillOfSession(sessionId: string): string | null {
  return read(sessionId)?.skill ?? null;
}

export function dirOfSession(sessionId: string): string | null {
  return read(sessionId)?.dir ?? null;
}
