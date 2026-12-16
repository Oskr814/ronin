import { createHash } from 'node:crypto';
import { arch } from 'node:os';
import { dirname, join, matchesGlob } from 'node:path';
import { config } from '@platform/config/config.js';
import { host } from '@platform/host/host.js';
import { log } from '@platform/logger.js';
import { pidAlive } from '@platform/workers/process.js';
import { agentUsersOn, leaseAgentUser, releaseAgentUser, repoGroup, type AgentUser } from '../agent-user.js';
import { activeRepo, type RepoEntry } from '../repo-context.js';
import { AGENT_ENV_KEYS } from '../sealed-env.js';
import { agentSetupOf, renderTools, type AgentSetup } from './manifest.js';

// The repo's environment for the agent's runs (#1044): the manifest's
// `agent.setup`, run once per repo, architecture and version of what it
// depends on, and kept for every run after it.
//
// Where: <repo's directory>/ronin-tools/<arch>/<key>, next to its clone
// (/repos/<org>/<repo>/ in the image), fenced like it to the repo's group,
// so only that repo's runs reach it. The key is what the setup depends on:
// the block itself and the files its `rerunOn` matches on the base branch.
// A new key is a new directory: what a tool writes there with its absolute
// path (a shim, a gem's extension) stays valid, and a run still using the
// one before isn't pulled from under it.
//
// How: as an agent's user of its own (agent-user.ts), on a copy of the base
// branch, with HOME inside the cache — nothing of ronin's environment, as
// any of the agent's runs. Once it's done the cache is root's and read-only
// for the repo's group: a run uses it, and none can change it for the next.
//
// Never stops a run: one that fails is said in the run's prompt, so the
// agent doesn't build it on its own, and isn't tried again for a while.

export interface AgentTools {
  // ready: in the run's environment; failed: the agent is told, and goes on.
  status: 'ready' | 'failed';
  dir: string;
  // What the run adds: its environment, and what goes before its PATH.
  env: Record<string, string>;
  path: string[];
  steps: string[];
  error?: string;
}

// A failed setup isn't tried again by every run: only after this long, or
// once what it depends on changes (a new key).
export const RETRY_FAILED_MS = 60 * 60_000;
// How many versions of the cache are kept per repo and architecture.
export const TOOLS_KEPT = 2;
const DEFAULT_STEP_SECONDS = 30 * 60;
const POLL_MS = 2000;
const READY = '.ronin-ready';
const MANIFEST_MAX_BUFFER = 10 * 1024 * 1024;

export function toolsRoot(entry: Pick<RepoEntry, 'productRepoPath'>): string {
  return join(dirname(entry.productRepoPath), 'ronin-tools');
}

const baseRef = (entry: RepoEntry) => entry.worktreeBaseRef ?? config.worktreeBaseRef;

// ronin's manifest (#925); while it has none, the repo's on the base branch.
async function manifestText(entry: RepoEntry): Promise<string | null> {
  if (entry.appManifest?.text) return entry.appManifest.text;

  return host()
    .exec('git', ['show', `${baseRef(entry)}:ronin.app.json`], { cwd: entry.productRepoPath, maxBuffer: MANIFEST_MAX_BUFFER })
    .then(
      ({ stdout }) => stdout,
      () => null,
    );
}

// The block, the architecture and the content of what `rerunOn` matches at
// `ref`, by git's blob ids.
export async function setupKey(setup: AgentSetup, entry: RepoEntry, machine = arch()): Promise<string> {
  const hash = createHash('sha256');
  hash.update(`${machine}\n${JSON.stringify(setup)}\n`);
  if (setup.rerunOn) {
    const { stdout } = await host().exec('git', ['ls-tree', '-r', '--full-tree', baseRef(entry)], { cwd: entry.productRepoPath, maxBuffer: 64 * 1024 * 1024 });
    for (const line of stdout.split('\n')) {
      const [meta, path] = line.split('\t');
      if (path && setup.rerunOn.some((glob) => matchesGlob(path, glob))) hash.update(`${meta.split(' ')[2]} ${path}\n`);
    }
  }

  return hash.digest('hex').slice(0, 16);
}

function toolsOf(setup: AgentSetup, dir: string, status: AgentTools['status'], error?: string): AgentTools {
  return {
    status,
    dir,
    env: { RONIN_TOOLS: dir, ...Object.fromEntries(Object.entries(setup.env ?? {}).map(([k, v]) => [k, renderTools(v, dir)])) },
    path: (setup.path ?? []).map((p) => renderTools(p, dir)),
    steps: setup.steps.map((s) => s.name ?? s.run),
    ...(error ? { error } : {}),
  };
}

// The PATH of a run with the tools before it.
export function withToolsPath(tools: AgentTools | null, path: string): string {
  return tools?.status === 'ready' && tools.path.length ? [...tools.path, path].join(':') : path;
}

const building = new Map<string, Promise<AgentTools>>();

// The repo's tools for a run of the active repo: ready, failed, or null
// when its manifest has no `agent.setup`. Waits while another run prepares
// them.
export async function prepareAgentTools(): Promise<AgentTools | null> {
  const entry = activeRepo();
  const setup = agentSetupOf(await manifestText(entry));
  if (!setup) return null;

  const dir = join(toolsRoot(entry), arch(), await setupKey(setup, entry));
  let pending = building.get(dir);
  if (!pending) {
    pending = settle(setup, dir, entry).finally(() => building.delete(dir));
    building.set(dir, pending);
  }

  return pending;
}

async function failedRecently(dir: string): Promise<string | null> {
  const text = await host()
    .fs.readFile(`${dir}.failed`, 'utf8')
    .catch(() => null);
  if (text === null) return null;

  const [at, ...error] = text.split('\n');

  return Date.now() - Number(at) < RETRY_FAILED_MS ? error.join('\n') : null;
}

async function settle(setup: AgentSetup, dir: string, entry: RepoEntry): Promise<AgentTools> {
  const timeoutMs = setup.steps.reduce((sum, s) => sum + (s.timeoutSeconds ?? DEFAULT_STEP_SECONDS) * 1000, 0);
  const deadline = Date.now() + timeoutMs + 60_000;
  for (;;) {
    if (await host().fs.exists(join(dir, READY))) return toolsOf(setup, dir, 'ready');

    const failed = await failedRecently(dir);
    if (failed !== null) return toolsOf(setup, dir, 'failed', failed);

    if (await takeLock(dir)) {
      try {
        return await build(setup, dir, entry);
      } finally {
        await host().fs.rm(`${dir}.lock`, { recursive: true, force: true });
      }
    }

    if (Date.now() > deadline) return toolsOf(setup, dir, 'failed', 'otra corrida sigue preparando el entorno y no terminó a tiempo');
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

// A directory next to the version's: mkdir fails when it's there, so only
// one process builds a version, in the API's container or the runner's
// (they share their processes). One whose holder is gone is taken over.
async function takeLock(dir: string): Promise<boolean> {
  const lock = `${dir}.lock`;
  await host().fs.mkdir(dirname(dir), { recursive: true });
  try {
    await host().fs.mkdir(lock);
  } catch {
    const holder = Number(
      await host()
        .fs.readFile(join(lock, 'pid'), 'utf8')
        .catch(() => ''),
    );
    if (pidAlive(holder)) return false;

    // Not written yet, or its holder is gone.
    const age = await host()
      .exec('stat', ['-c', '%Y', lock])
      .then(({ stdout }) => Date.now() - Number(stdout.trim()) * 1000)
      .catch(() => Infinity);
    if (!holder && age < 30_000) return false;

    await host().fs.rm(lock, { recursive: true, force: true });

    return takeLock(dir);
  }
  await host().fs.writeFile(join(lock, 'pid'), String(process.pid));

  return true;
}

// Root's and the repo's group's, read-only for it: what a run reads. The
// directories above a version, alone; a version, with all it holds.
async function seal(path: string, gid: number | null, recursive = false): Promise<void> {
  if (gid === null) return;

  const r = recursive ? ['-R'] : [];
  await host().exec('chown', [...r, `0:${gid}`, path]);
  await host().exec('chmod', [...r, 'u+rwX,g+rX,g-w,o-rwx', path]);
}

async function build(setup: AgentSetup, dir: string, entry: RepoEntry): Promise<AgentTools> {
  const started = Date.now();
  const gid = agentUsersOn() ? repoGroup(entry.productRepo) : null;
  const logFile = `${dir}.log`;
  await host().fs.rm(dir, { recursive: true, force: true });
  await host().fs.mkdir(join(dir, 'home'), { recursive: true });
  await host().fs.writeFile(logFile, '');
  await seal(dirname(dirname(dir)), gid);
  await seal(dirname(dir), gid);

  const user = await leaseAgentUser('agent-setup');
  const work = await host().fs.mkdtemp('ronin-setup-');
  log.info(`agent setup de ${entry.productRepo}: preparando ${dir}`);
  try {
    if (user) await host().exec('chown', ['-R', `${user.uid}:${user.gid}`, dir, work]);

    const env = setupEnv(setup, dir, user);
    const ids = user ? { uid: user.uid, gid: user.gid } : {};
    // The base branch, from the shared clone, which is root's: git reads it
    // as another user only when told it's safe (as agent-user.ts does in
    // the user's own HOME, which isn't this one).
    const archive = join(work, '.ronin-src.tar');
    const source = `git -c safe.directory='*' -C '${entry.productRepoPath}' archive -o '${archive}' '${baseRef(entry)}' && tar -xf '${archive}' -C '${work}' && rm '${archive}'`;
    await host().runLogged(source, {
      cwd: work,
      env,
      logFile,
      timeoutMs: 10 * 60_000,
      ...ids,
    });
    for (const step of setup.steps) {
      await host().runLogged(renderTools(step.run, dir), {
        cwd: join(work, step.cwd ?? '.'),
        env,
        logFile,
        timeoutMs: (step.timeoutSeconds ?? DEFAULT_STEP_SECONDS) * 1000,
        ...ids,
      });
    }

    await host().fs.writeFile(join(dir, READY), new Date().toISOString());
    await seal(dir, gid, true);
    await host().fs.rm(`${dir}.failed`, { force: true });
    log.info(`agent setup de ${entry.productRepo}: listo en ${Math.round((Date.now() - started) / 1000)} s`);
    await pruneTools(dirname(dir)).catch((error) => log.error(`agent setup de ${entry.productRepo}: no se pudieron borrar las versiones viejas`, error));

    return toolsOf(setup, dir, 'ready');
  } catch (error) {
    const message = (error as Error).message.slice(-4000);
    log.error(`agent setup de ${entry.productRepo}: falló`, error);
    await host().fs.rm(dir, { recursive: true, force: true });
    await host().fs.writeFile(`${dir}.failed`, `${Date.now()}\n${message}`);

    return toolsOf(setup, dir, 'failed', message);
  } finally {
    await releaseAgentUser(user).catch((error) => log.error('agent setup: no se pudo liberar el usuario', error));
    await host().fs.rm(work, { recursive: true, force: true });
  }
}

// Nothing of ronin's environment: what a sealed run keeps (sealed-env.ts),
// HOME inside the cache, so what the tools install by default stays there,
// and the block's own.
function setupEnv(setup: AgentSetup, dir: string, user: AgentUser | null): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of AGENT_ENV_KEYS) if (process.env[key] !== undefined) env[key] = process.env[key];

  const tools = toolsOf(setup, dir, 'ready');

  return {
    ...env,
    ...(user ? { USER: user.name, LOGNAME: user.name } : {}),
    ...tools.env,
    HOME: join(dir, 'home'),
    CI: 'true',
    PATH: withToolsPath(tools, process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin'),
  };
}

// The newest versions of an architecture's cache stay; the rest go, with
// what a failed one left. One being built (its lock) is left alone.
export async function pruneTools(archDir: string, kept = TOOLS_KEPT): Promise<number> {
  const names = await host()
    .fs.readdir(archDir)
    .catch(() => [] as string[]);
  const versions = names.filter((n) => /^[0-9a-f]{16}$/.test(n));
  const ready: Array<{ name: string; at: number }> = [];
  for (const name of versions) {
    if (names.includes(`${name}.lock`)) continue;

    const at = await host()
      .fs.readFile(join(archDir, name, READY), 'utf8')
      .then((text) => Date.parse(text))
      .catch(() => NaN);
    ready.push({ name, at: Number.isNaN(at) ? 0 : at });
  }

  const gone = ready.sort((a, b) => b.at - a.at).slice(kept);
  for (const { name } of gone) {
    await host().fs.rm(join(archDir, name), { recursive: true, force: true });
    await host().fs.rm(join(archDir, `${name}.log`), { force: true });
  }

  return gone.length;
}
