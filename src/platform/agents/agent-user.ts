import { randomBytes } from 'node:crypto';
import { link, mkdir, readdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { config } from '../config/config.js';
import { host, type ExecOptions } from '../host/host.js';
import { activeRepo, type RepoEntry } from './repo-context.js';
import { loadRepos } from '../config/repos.js';
import { pidAlive } from '../workers/process.js';
import { log } from '../logger.js';

// The users agents run as (#257): not root, so an agent can't read ronin's
// environment (/proc of its processes), its data (/data), the Docker
// certificates or the Tailscale socket — what it changes outside its
// checkout goes through ronin's actions.
//
// One user per run, leased for it and wiped when it ends: its own uid, an
// empty HOME (700) and its own clone (705, below), nothing shared with any
// other run. With one user per Claude account, as before, every run of the
// account shared the uid: one could write into another's clone (.git/hooks,
// .git/config) or HOME (~/.gitconfig, ~/.bashrc), or leave a process
// running for a later one, and what it planted ran inside the other run —
// where it could reach that run's actions, which answer any process the
// run's `claude` started (actions/peer.ts). Now nothing of a run's is
// writable by another, and nothing of a user survives its lease.
//
// What outlives a run — a preview's checkout and its dev servers, an
// exploration's app, a prototype's, a conflict's checkout — gets a user of
// its own for as long as the checkout lives (`checkout`), and the runs that
// work in it go as that user (agent-task.ts): they share the checkout by
// design. The lease is released when the checkout is torn down
// (runtime/app.ts's removeAppCheckout).
//
// A lease is a file in config.agentLeasesDir, root's, in ronin's data: the
// API and the runner share it, as they share their processes (compose.yml,
// `pid: service:procs`). It's created with link(), which fails if it exists,
// so a slot never has two holders. It holds the holder's pid (and the
// process's start, so a reused pid doesn't count) and, for a checkout, its
// path: a lease whose holder is gone, and whose checkout is too, is stale,
// and anyone may take its slot. Whoever takes a slot first kills every
// process of its uid and deletes what the uid owns in HOME and the temp
// dirs; a slot that can't be wiped isn't handed out. A release does the
// same. The ids of the Claude account have nothing to do with the uid any
// more: its usage stays the account's (claude-usage.ts).
//
// Each container has its own /home and /tmp. Who used a uid last in this
// one is kept in a marker next to the homes: the first time a lease is used
// here, what an earlier holder of its uid left here goes (readyHere).
//
// Reading the repo: the shared clone is root's, in /repos/<org>/<repo>/,
// fenced to a group of its own (repoGroup, its gid from the repo's name),
// 750. A run's processes have that group as their primary group, the only
// one they get — node drops supplementary groups when it changes the user —
// so a run reads its own repo's clone and no other repo's. Its clone and
// HOME are its uid's, with nothing for the group: another run of the same
// repo can't open them.
//
// The image says where the users go (RONIN_AGENT_UID_BASE). Without it (a
// runner installed by hand) agents run as ronin's own user, as before.

export interface AgentUser {
  name: string;
  uid: number;
  gid: number;
  home: string;
}

export interface AgentLease extends AgentUser {
  id: string;
  slot: number;
  purpose: string;
  // The checkout it lives with, when it outlives a run.
  checkout?: string;
}

interface LeaseRecord extends AgentLease {
  pid: number;
  start: string | null;
  at: number;
}

// The uids of the users of before, one per account, went up to base + 5000:
// the slots start above them, so none gets the files one of those left.
const LEGACY_SPAN = 5_000;
const SLOTS = 1_000;
// The repos' groups, apart from the users' own.
const GROUP_OFFSET = 10_000;
const GROUP_SPAN = 10_000;
// The groups of apartFrom, above the repos'.
const APART_OFFSET = 20_000;
// A checkout's lease is taken before its clone exists: for this long its
// holder alone keeps it.
const CLONE_GRACE_MS = 10 * 60_000;
// Where any user can write.
export const TEMP_DIRS = ['/tmp', '/var/tmp', '/dev/shm', '/run/lock', '/dev/mqueue'];

export function agentUsersOn(): boolean {
  return config.agentUidBase != null && Number.isFinite(config.agentUidBase);
}

// FNV-1a: the same repo, the same group, in every container.
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  return h;
}

export function repoGroup(productRepo: string): number {
  return config.agentUidBase! + GROUP_OFFSET + (hash(productRepo.toLowerCase()) % GROUP_SPAN);
}

function slotUser(slot: number, gid: number): AgentUser {
  const name = `agent-${slot}`;
  return { name, uid: config.agentUidBase! + LEGACY_SPAN + slot, gid, home: `${config.agentHomeBase}/${name}` };
}

// How to run a command as that user: its ids and an environment of its own,
// nothing of ronin's.
export function asAgent(user: AgentUser, opts: ExecOptions = {}): ExecOptions {
  return {
    ...opts,
    uid: user.uid,
    gid: user.gid,
    env: { PATH: process.env.PATH, HOME: user.home, LANG: process.env.LANG ?? 'C.UTF-8', ...opts.env },
  };
}

// The same user in a group apart, for a process whose environment its agents
// must not read: /proc gives it only to one of the same user and group. The
// group has no name in the container, or the user could join its own with
// `sg`. The repo's stays as a supplementary one, which /proc doesn't count:
// without it the process can't reach its checkout (fence).
export function apartFrom(user: AgentUser): { uid: number; gid: number; groups: number[] } {
  return { uid: user.uid, gid: user.uid + APART_OFFSET, groups: [user.gid] };
}

const slotFile = (slot: number) => join(config.agentLeasesDir, String(slot));
const markerDir = () => join(config.agentHomeBase, '.ronin-agent-users');

let dirsReady: Promise<void> | null = null;

function readyDirs(): Promise<void> {
  dirsReady ??= (async () => {
    for (const dir of [config.agentLeasesDir, markerDir()]) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await host().exec('chown', ['0:0', dir]);
      await host().exec('chmod', ['700', dir]);
    }
  })();
  dirsReady.catch(() => {
    dirsReady = null;
  });
  return dirsReady;
}

// The process's start, from /proc: with the pid, who it is.
async function startOf(pid: number): Promise<string | null> {
  try {
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? null;
  } catch {
    return null;
  }
}

async function holderAlive(record: LeaseRecord): Promise<boolean> {
  if (!pidAlive(record.pid)) return false;
  const start = await startOf(record.pid);
  return record.start === null || start === null || start === record.start;
}

async function stale(record: LeaseRecord, now = Date.now()): Promise<boolean> {
  if (record.checkout) {
    if (await host().fs.exists(record.checkout)) return false;
    return !(now - record.at < CLONE_GRACE_MS && (await holderAlive(record)));
  }
  return !(await holderAlive(record));
}

function parse(raw: string): LeaseRecord | null {
  try {
    const record = JSON.parse(raw) as LeaseRecord;
    return typeof record.id === 'string' && Number.isInteger(record.uid) ? record : null;
  } catch {
    return null;
  }
}

async function readRecord(slot: number): Promise<{ raw: string; record: LeaseRecord | null } | null> {
  const raw = await readFile(slotFile(slot), 'utf8').catch(() => null);
  return raw === null ? null : { raw, record: parse(raw) };
}

// The slot's file, written whole and then linked in place: link fails if
// the file is there, so only one of two at the same time gets it.
async function claim(record: LeaseRecord): Promise<boolean> {
  const file = slotFile(record.slot);
  const draft = `${file}.${record.id}.new`;
  await writeFile(draft, JSON.stringify(record), { mode: 0o600 });
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await link(draft, file);
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      if (!(await dropIfStale(record.slot))) return false;
    }
    return false;
  } finally {
    await unlink(draft).catch(() => {});
  }
}

// A stale lease out of the way: moved aside in one step, and put back if
// what moved was a new lease someone took meanwhile.
async function dropIfStale(slot: number): Promise<boolean> {
  const current = await readRecord(slot);
  if (!current) return true;
  if (current.record && !(await stale(current.record))) return false;
  const file = slotFile(slot);
  const aside = `${file}.${randomBytes(6).toString('hex')}.stale`;
  try {
    await rename(file, aside);
  } catch {
    return false;
  }
  if ((await readFile(aside, 'utf8').catch(() => null)) !== current.raw) {
    await link(aside, file).catch(() => {});
    await unlink(aside).catch(() => {});
    return false;
  }
  await unlink(aside).catch(() => {});
  return true;
}

// Every process of the uid, in both containers (they share the PID
// namespace). pgrep says when none is left.
async function killAll(uid: number): Promise<void> {
  for (let attempt = 0; attempt < 25; attempt++) {
    await host()
      .exec('pkill', ['-KILL', '-U', String(uid)])
      .catch(() => {});
    const left = await host()
      .exec('pgrep', ['-U', String(uid)])
      .then(
        () => true,
        (error: { code?: number }) => (error.code === 1 ? false : Promise.reject(error)),
      );
    if (!left) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`quedan procesos del uid ${uid}`);
}

// What the uid has in this container: its HOME, and what it left where
// anyone writes.
async function wipeHere(user: AgentUser): Promise<void> {
  await rm(user.home, { recursive: true, force: true });
  for (const dir of TEMP_DIRS) {
    if (!(await host().fs.exists(dir))) continue;
    await host().exec('find', [dir, '-xdev', '-mindepth', '1', '-uid', String(user.uid), '-prune', '-exec', 'rm', '-rf', '--', '{}', '+']);
  }
}

const made = new Map<number, Promise<void>>();

// The slot's user in this container's passwd: git and the tools an agent
// runs look it up. The same name and uid every time; only the lease is new.
function makeUser(user: AgentUser): Promise<void> {
  let making = made.get(user.uid);
  if (!making) {
    making = (async () => {
      const existing = (
        await host()
          .exec('getent', ['passwd', String(user.uid)])
          .catch(() => ({ stdout: '' }))
      ).stdout.split(':')[0];
      if (existing && existing !== user.name) throw new Error(`el uid ${user.uid} de ${user.name} ya es de ${existing}`);
      if (!existing)
        await host().exec('useradd', [
          '--uid',
          String(user.uid),
          '--user-group',
          '--no-create-home',
          '--home-dir',
          user.home,
          '--shell',
          '/bin/bash',
          user.name,
        ]);
    })();
    made.set(user.uid, making);
    making.catch(() => made.delete(user.uid));
  }
  return making;
}

// The lease, ready in this container: the first time it's used here, what
// an earlier holder of its uid left here goes, and its HOME is made, empty.
// It reads the shared clone, which is root's: git refuses another user's
// repo unless told it's safe — the other way around never happens, ronin
// never runs git as root inside an agent's clone.
async function readyHere(lease: AgentLease): Promise<void> {
  await readyDirs();
  const marker = join(markerDir(), String(lease.slot));
  if ((await readFile(marker, 'utf8').catch(() => '')) === lease.id) return;
  await makeUser(lease);
  await wipeHere(lease);
  await mkdir(lease.home, { recursive: true, mode: 0o700 });
  await host().exec('chown', [`${lease.uid}:${lease.gid}`, lease.home]);
  await host().exec('chmod', ['700', lease.home]);
  await host().exec('git', ['config', '--global', 'safe.directory', '*'], asAgent(lease));
  await writeFile(marker, lease.id, { mode: 0o600 });
}

// A repo's own directory — its clone and its worktrees, when they share one
// (the image's layout, /repos/<org>/<repo>/{repo,ronin-worktrees}) — open
// only to root and its repo's group.
async function fence(entry: RepoEntry): Promise<void> {
  const root = dirname(entry.productRepoPath);
  const worktrees = process.env.WORKTREE_BASE_PATH || `${root}/ronin-worktrees`;
  if (!worktrees.startsWith(`${root}/`)) return;
  await host().exec('chgrp', [String(repoGroup(entry.productRepo)), root]);
  await host().exec('chmod', ['750', root]);
}

let fenced: Promise<void> | null = null;

// Before the first lease: every repo of repos.json closed to the other
// repos' runs — not only this one's, or a repo that hasn't run yet would
// stay open to them.
async function fenceRepos(): Promise<void> {
  fenced ??= loadRepos().then(async (repos) => {
    const byGroup = new Map<number, string>();
    for (const repo of repos) {
      const other = byGroup.get(repoGroup(repo.productRepo));
      if (other && other !== repo.productRepo) throw new Error(`${repo.productRepo} y ${other} caen en el mismo grupo`);
      byGroup.set(repoGroup(repo.productRepo), repo.productRepo);
    }
    await Promise.all(repos.map(fence));
  });
  try {
    await fenced;
  } catch (error) {
    fenced = null;
    throw error;
  }
}

// A user of its own for `purpose`, in the active repo: for one run, or,
// with `checkout`, for as long as that checkout lives. Null without agent
// users (a runner installed by hand).
export async function leaseAgentUser(purpose: string, opts: { checkout?: string } = {}): Promise<AgentLease | null> {
  if (!agentUsersOn()) return null;
  await fenceRepos();
  await readyDirs();
  const gid = repoGroup(activeRepo().productRepo);
  for (let slot = 1; slot <= SLOTS; slot++) {
    const lease: AgentLease = {
      ...slotUser(slot, gid),
      id: randomBytes(8).toString('hex'),
      slot,
      purpose,
      ...(opts.checkout ? { checkout: opts.checkout } : {}),
    };
    const record: LeaseRecord = { ...lease, pid: process.pid, start: await startOf(process.pid), at: Date.now() };
    if (!(await claim(record))) continue;
    try {
      await killAll(lease.uid);
      await readyHere(lease);
      return lease;
    } catch (error) {
      // Never handed out unwiped: the slot goes back, for whoever can.
      log.error(`${lease.name}: no se pudo limpiar, se salta`, error);
      await dropLease(lease);
    }
  }
  throw new Error(`no queda ningún usuario de agente libre (${SLOTS})`);
}

async function dropLease(lease: AgentLease): Promise<boolean> {
  const current = await readRecord(lease.slot);
  if (current?.record?.id !== lease.id) return false;
  await unlink(slotFile(lease.slot)).catch(() => {});
  return true;
}

// The run or checkout is over: its processes and files go, and the slot is
// free. Once: a lease already released (its slot may be someone else's
// now) is left alone.
export async function releaseAgentUser(lease: AgentLease | null): Promise<void> {
  if (!lease) return;
  const current = await readRecord(lease.slot);
  if (current?.record?.id !== lease.id) return;
  try {
    await killAll(lease.uid);
    await wipeHere(lease);
    await rm(join(markerDir(), String(lease.slot)), { force: true });
  } finally {
    // Whoever takes the slot next wipes it again before using it.
    await dropLease(lease);
  }
}

async function leases(): Promise<LeaseRecord[]> {
  const names = await readdir(config.agentLeasesDir).catch(() => [] as string[]);
  const records = await Promise.all(names.filter((name) => /^\d+$/.test(name)).map(async (name) => (await readRecord(Number(name)))?.record ?? null));
  return records.filter((r): r is LeaseRecord => r !== null);
}

function leaseOf(record: LeaseRecord): AgentLease {
  const { pid: _pid, start: _start, at: _at, ...lease } = record;
  return lease;
}

// The user a checkout belongs to, ready to use here; null when no lease
// has it (ronin's own worktree, or a clone from before leases, which isn't
// trusted).
export async function checkoutLease(dir: string): Promise<AgentLease | null> {
  if (!agentUsersOn()) return null;
  const record = (await leases()).find((r) => r.checkout === dir);
  if (!record) return null;
  const lease = leaseOf(record);
  await readyHere(lease);
  return lease;
}

// Once a checkout is gone, its user goes too.
export async function releaseCheckout(dir: string): Promise<void> {
  if (!agentUsersOn()) return;
  const record = (await leases()).find((r) => r.checkout === dir);
  if (record) await releaseAgentUser(leaseOf(record));
}
