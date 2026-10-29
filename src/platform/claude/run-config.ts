import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { config } from '../config/config.js';
import { host } from '../host/host.js';
import { log } from '../logger.js';
import type { AgentUser } from '../agents/agent-user.js';

// The Claude config of a run as an agent's user (claude-runner.ts): a
// directory of its own, empty, made by root for the run and handed to its
// user (700), with the account's token in the environment instead of the
// account's files. Nothing a run writes there (settings, hooks, CLAUDE.md,
// its sessions) reaches another run: it's deleted when the run ends.
//
// What outlives it is the run's session, for `--resume` (the API fallback
// goes on in the session the quota cut, agent-task.ts). Claude keeps it at
// projects/<cwd as a slug>/<session id>.jsonl, and its subagents' under
// projects/<slug>/<session id>/. After the run root takes the directory
// back and copies them to config.claudeSessionsDir/<account>/<slug>/, which
// only root reads; a run that resumes gets its session copied in at the
// same path before it starts. The slug isn't worked out here: it's the
// folder Claude made, and a resume runs in the same checkout.

// Enough for a quota cut and the fallback right after it.
const SESSION_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
// A run is killed at agentTaskTimeoutMs: a directory older than that and
// this margin is of a process that died before it could delete it.
const STALE_MARGIN_MS = 60 * 60 * 1000;

const SESSION_ID = /^[\w-]{1,100}$/;

let parentReady: Promise<void> | null = null;

// Root's, and listed only by root (711): a run reaches its own directory by
// its name, never the others'.
function readyParent(): Promise<void> {
  parentReady ??= (async () => {
    await mkdir(config.claudeRunsDir, { recursive: true, mode: 0o711 });
    await host().exec('chown', ['0:0', config.claudeRunsDir]);
    await host().exec('chmod', ['711', config.claudeRunsDir]);
  })();
  parentReady.catch(() => { parentReady = null; });
  return parentReady;
}

export async function makeRunConfigDir(user: AgentUser, account: string, resume?: string, now = Date.now()): Promise<string> {
  await readyParent();
  await sweepStaleRunDirs(now);
  const dir = join(config.claudeRunsDir, `${user.name}-${now}-${randomBytes(6).toString('hex')}`);
  await mkdir(dir, { mode: 0o700 });
  // Still root's: nothing of the agent's is in it yet.
  if (resume) await restoreSession(dir, account, resume);
  await host().exec('chown', ['-R', `${user.uid}:${user.gid}`, dir]);
  await host().exec('chmod', ['700', dir]);
  return dir;
}

async function restoreSession(dir: string, account: string, sessionId: string): Promise<void> {
  if (!SESSION_ID.test(sessionId)) return;
  const store = join(config.claudeSessionsDir, safeName(account));
  for (const slug of await dirsIn(store)) {
    const file = join(store, slug, `${sessionId}.jsonl`);
    if (!(await isFile(file))) continue;
    await mkdir(join(dir, 'projects', slug), { recursive: true, mode: 0o700 });
    await copyFile(file, join(dir, 'projects', slug, `${sessionId}.jsonl`));
    await copyTree(join(store, slug, sessionId), join(dir, 'projects', slug, sessionId));
    return;
  }
}

// After the run, success or not. Root takes the directory back first — its
// top, so nothing of the agent's can still reach in by its path, then the
// rest, so nothing still running can swap a folder for a link — and only
// copies regular files.
export async function keepRunSessions(dir: string, account: string, now = Date.now()): Promise<void> {
  await host().exec('chown', ['0:0', dir]);
  await host().exec('chmod', ['700', dir]);
  await host().exec('chown', ['-R', '0:0', dir]);
  const store = join(config.claudeSessionsDir, safeName(account));
  const projects = join(dir, 'projects');
  for (const slug of await dirsIn(projects)) {
    const entries = await readdir(join(projects, slug), { withFileTypes: true });
    const sessions = entries.filter((e) => e.isFile() && e.name.endsWith('.jsonl')).map((e) => e.name.slice(0, -'.jsonl'.length)).filter((id) => SESSION_ID.test(id));
    for (const id of sessions) {
      await mkdir(join(store, slug), { recursive: true, mode: 0o700 });
      await copyFile(join(projects, slug, `${id}.jsonl`), join(store, slug, `${id}.jsonl`));
      await copyTree(join(projects, slug, id), join(store, slug, id));
    }
  }
  await pruneSessions(store, now).catch((error) => log.error(`no se pudieron borrar las sesiones viejas de ${account}`, error));
}

export async function removeRunConfigDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}

// The account's name as a folder: the same one claude-usage.ts gives, which
// is already plain, but never a path.
const safeName = (account: string) => account.replace(/[^\w.-]/g, '-').replace(/^\.+/, '') || 'default';

async function dirsIn(path: string): Promise<string[]> {
  try {
    return (await readdir(path, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}

async function isFile(path: string): Promise<boolean> {
  return stat(path).then((s) => s.isFile(), () => false);
}

// Only directories and regular files: a link is left out.
async function copyTree(from: string, to: string): Promise<void> {
  let entries;
  try {
    entries = await readdir(from, { withFileTypes: true });
  } catch {
    return;
  }
  await mkdir(to, { recursive: true, mode: 0o700 });
  for (const entry of entries) {
    if (entry.isFile()) await copyFile(join(from, entry.name), join(to, entry.name));
    else if (entry.isDirectory()) await copyTree(join(from, entry.name), join(to, entry.name));
  }
}

// The sessions not touched in SESSION_KEEP_MS: a copy refreshes its time.
async function pruneSessions(store: string, now: number): Promise<void> {
  for (const slug of await dirsIn(store)) {
    for (const entry of await readdir(join(store, slug), { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
      const file = join(store, slug, entry.name);
      if (now - (await stat(file)).mtimeMs < SESSION_KEEP_MS) continue;
      await rm(file, { force: true });
      await rm(join(store, slug, entry.name.slice(0, -'.jsonl'.length)), { recursive: true, force: true });
    }
  }
}

// The directories of runs whose process died before deleting them.
async function sweepStaleRunDirs(now: number): Promise<void> {
  const limit = config.agentTaskTimeoutMs + STALE_MARGIN_MS;
  const names = await readdir(config.claudeRunsDir).catch(() => [] as string[]);
  for (const name of names) {
    const made = Number(/-(\d{13})-[0-9a-f]+$/.exec(name)?.[1]);
    if (made && now - made > limit) await removeRunConfigDir(join(config.claudeRunsDir, name)).catch(() => {});
  }
}
