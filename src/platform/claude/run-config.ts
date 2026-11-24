import { randomBytes } from 'node:crypto';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { config } from '../config/config.js';
import { host } from '../host/host.js';
import type { AgentUser } from '../agents/agent-user.js';

// The Claude config of a run as an agent's user
// (integrations/claude/process.ts): a directory of its own, empty, made by root for the run and handed to its
// user (700), with the account's token in the environment instead of the
// account's files. Nothing a run writes there (settings, hooks, CLAUDE.md,
// its sessions) reaches another run: it's deleted when the run ends.

// A run is killed at agentTaskTimeoutMs: a directory older than that and
// this margin is of a process that died before it could delete it.
const STALE_MARGIN_MS = 60 * 60 * 1000;

let parentReady: Promise<void> | null = null;

// Root's, and listed only by root (711): a run reaches its own directory by
// its name, never the others'.
function readyParent(): Promise<void> {
  parentReady ??= (async () => {
    await mkdir(config.claudeRunsDir, { recursive: true, mode: 0o711 });
    await host().exec('chown', ['0:0', config.claudeRunsDir]);
    await host().exec('chmod', ['711', config.claudeRunsDir]);
  })();
  parentReady.catch(() => {
    parentReady = null;
  });
  return parentReady;
}

export async function makeRunConfigDir(user: AgentUser, now = Date.now()): Promise<string> {
  await readyParent();
  await sweepStaleRunDirs(now);
  const dir = join(config.claudeRunsDir, `${user.name}-${now}-${randomBytes(6).toString('hex')}`);
  await mkdir(dir, { mode: 0o700 });
  await host().exec('chown', ['-R', `${user.uid}:${user.gid}`, dir]);
  await host().exec('chmod', ['700', dir]);
  return dir;
}

export async function removeRunConfigDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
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

// A config directory that outlives its run (#772): a spec's conversation
// resumes its agent's session in a later process, so the session has to be
// there. Its caller's, in its own place (next to the checkout); made the
// user's, 700, every time, since the user may be a new lease after a
// restart.
export async function keptConfigDir(dir: string, user: AgentUser): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await host().exec('chown', ['-R', `${user.uid}:${user.gid}`, dir]);
  await host().exec('chmod', ['700', dir]);
}
