import { readdir, readFile, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { join } from 'node:path';
import { config } from '../config/config.js';
import { loadRepos } from '../config/repos.js';
import { agentCloneAt, resolveCloneRef } from '../git/agent-clones.js';
import { keepCommits } from '../git/workshop-commits.js';
import type { OpenHead } from '../git/worktree.js';
import { host } from '../host/host.js';
import { withResourceLock } from '../locks/locks.js';
import { log } from '../logger.js';
import { AgentQuotaError, AgentTimeoutError } from './errors.js';
import { asAgent, checkoutLease, leaseAgentUser, releaseAgentUser, releaseCheckout, type AgentLease } from './agent-user.js';
import type { PreparedTask, TaskCheckout } from './agent-task-types.js';
import { agentDirOf, sessionKept } from './conversation/session.js';
import { activeRepo, withActiveRepo } from './repo-context.js';

// The workshop of a branch (#898): the clone where ronin works on a PR, and
// the agent's session, kept from one run to the next until the PR is merged
// or closed. Each run on the branch starts in the same clone (its
// dependencies already installed) and resumes the session of the one before
// (`--resume`, the engine of #841): the agent that fixes a review is the one
// that wrote the code. The clone belongs to a user of its own while it lives
// (agent-user.ts's `checkout`), and one run works in it at a time.
//
// A run starts from the branch as origin has it, as a fresh clone did: what
// a run left without pushing is thrown away, but not what git ignores (its
// node_modules, its builds).
//
// What it keeps, next to the clone, in `<clone>.agent/`: the agent's config
// (`claude/` or `codex/`, where its sessions are) and `workshop.json`, with the branch,
// its last session and when it was last used. The tick takes the workshop of
// a branch without an open PR (sweepWorkshops); past the disk limit
// (WORKSHOP_DISK_GB), the clones least used go, and their sessions stay
// (pruneWorkshops).

const PREFIX = 'workshop-';

// A branch without a PR yet is one that is being worked on: its workshop
// waits this long after its last use before the tick takes it.
const GRACE_MS = 60 * 60 * 1000;
// One whose last run was cut (out of quota, past its time, #950) waits for
// the next one, which may come only when the week's quota does.
const INTERRUPTED_GRACE_MS = 7 * 24 * GRACE_MS;

interface WorkshopState {
  branch: string;
  session?: string;
  at: string;
  // The questions' copy of the session (#898, part 2): forked from `from`,
  // the session as it was then. A new session of the branch forks anew.
  questions?: { from: string; session: string };
  // An app runs from the clone (a preview, #898 part 4): neither the sweep
  // nor the disk's limit takes it while it does.
  app?: boolean;
  // Changes asked of the PR's companion (#898, part 6), committed in the
  // clone and not pushed yet: nothing brings it back to origin while there
  // are, and a run waits for them to be sent, discarded or kept apart. `pr`,
  // the PR they're on (#1028; missing in a workshop from before).
  changes?: { owner: string; base: string; pr?: number };
  // The last run was cut before it finished (#950): the next one starts in
  // the tree it left, unpushed changes and all, and goes on with its session.
  interrupted?: boolean;
}

const graceOf = (state: WorkshopState | null) => (state?.interrupted ? INTERRUPTED_GRACE_MS : GRACE_MS);

// A run cut by the agent's limits, not one that went wrong: its work stays
// for the next. A run the quota didn't let start left nothing new.
const interruption = (error: unknown) => error instanceof AgentTimeoutError || (error instanceof AgentQuotaError && !error.gated);

export type WorkshopCheckout = Extract<TaskCheckout, { kind: 'branch' } | { kind: 'pr-branch' }>;

export const isWorkshopCheckout = (checkout: TaskCheckout): checkout is WorkshopCheckout => checkout.kind === 'branch' || checkout.kind === 'pr-branch';

export const workshopDirFor = (branch: string) => join(activeRepo().worktreeBasePath, `${PREFIX}${branch.replaceAll('/', '-')}`);

const homeOf = (dir: string) => `${dir}.agent`;
const stateFile = (dir: string) => join(homeOf(dir), 'workshop.json');
// A run of ronin waits for the workshop's unsent changes (#1028): the tick
// asks the companion to keep them apart, and only then, so they stay as long
// as nobody needs the workshop. Its own file: the run writes it while the
// companion writes workshop.json.
const wantedFile = (dir: string) => join(homeOf(dir), 'wanted.json');
const lockOf = (dir: string) => `workshop:${activeRepo().productRepo}:${dir.slice(dir.lastIndexOf('/') + 1)}`;

// The lock a run holds while it works in the clone, for whoever else
// writes in it (a live edit session).
export const workshopLock = lockOf;

async function readState(dir: string): Promise<WorkshopState | null> {
  try {
    const state = JSON.parse(await readFile(stateFile(dir), 'utf8')) as Partial<WorkshopState>;

    return typeof state.branch === 'string' && typeof state.at === 'string' ? (state as WorkshopState) : null;
  } catch {
    return null;
  }
}

async function writeState(dir: string, state: WorkshopState): Promise<void> {
  await host().fs.mkdir(homeOf(dir), { recursive: true, mode: 0o711 });
  await writeFile(stateFile(dir), JSON.stringify(state), { mode: 0o600 });
}

// Where the run starts: what ronin staged on the branch and hasn't
// published yet (#1220), the branch on origin, or, for ronin's own branch
// that origin doesn't have yet, its base.
async function startRef(branch: string, checkout: WorkshopCheckout): Promise<string> {
  const has = (ref: string) =>
    host()
      .exec('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: activeRepo().productRepoPath })
      .then(
        ({ stdout }) => stdout.trim() || null,
        () => null,
      );
  // By its commit: the clone, --shared, reads it from ronin's repo.
  const staged = await has(`refs/ronin/staged/${branch}`);
  if (staged) return staged;
  if (checkout.kind === 'pr-branch') return `origin/${branch}`;
  if (await has(`refs/remotes/origin/${branch}`)) return `origin/${branch}`;

  const base = checkout.baseBranch ?? activeRepo().worktreeBaseRef ?? config.worktreeBaseRef;

  return base.startsWith('origin/') ? base : `origin/${base}`;
}

// The clone, up to date with origin and on the run's starting point: the
// one it already has, or a new one with a user of its own.
async function ready(dir: string, branch: string, checkout: WorkshopCheckout, purpose: string): Promise<AgentLease> {
  const repo = activeRepo().productRepoPath;
  await host().exec('git', ['fetch', 'origin'], { cwd: repo });
  const ref = await startRef(branch, checkout);
  const held = (await host().fs.exists(join(dir, '.git'))) ? await checkoutLease(dir) : null;
  // Its pending changes stay as they are: whoever reads it reads them.
  const state = held ? await readState(dir) : null;
  if (held && state?.changes) return held;

  if (held) {
    // What an app's containers wrote in it is root's (a preview, part 4):
    // back to its user, or its git can't move or clean it.
    if (state?.app) await host().exec('chown', ['-R', `${held.uid}:${held.gid}`, dir]);
    const git = (args: string[]) => host().exec('git', args, asAgent(held, { cwd: dir }));
    await git(['fetch', '--quiet', '--no-tags', repo, '+refs/remotes/origin/*:refs/remotes/origin/*']);
    // A run that was cut left its work here, unpushed: the next goes on with it.
    if (state?.interrupted) return held;

    await git(['reset', '--quiet', '--hard']);
    await git(['clean', '--quiet', '-fd']);
    const sha = await resolveCloneRef(git, ref, repo);
    await git(checkout.kind === 'branch' ? ['checkout', '--quiet', '--force', '-B', branch, sha] : ['checkout', '--quiet', '--force', '--detach', sha]);

    return held;
  }

  // A clone without its user (one cut halfway, or from before) isn't trusted: it goes.
  await releaseCheckout(dir);
  await host().fs.rm(dir, { recursive: true, force: true });
  const lease = (await leaseAgentUser(purpose, { checkout: dir }))!;
  try {
    await agentCloneAt(dir, ref, lease);
    if (checkout.kind === 'branch') await host().exec('git', ['checkout', '--quiet', '-B', branch], asAgent(lease, { cwd: dir }));

    return lease;
  } catch (error) {
    await host()
      .fs.rm(dir, { recursive: true, force: true })
      .catch(() => {});
    await releaseAgentUser(lease).catch(() => {});
    throw error;
  }
}

export interface Workshop {
  dir: string;
  user: AgentLease;
  // The run's conversation: the session of the run before, while it's kept;
  // `interrupted` when that run was cut and its tree is the one it left.
  conversation: NonNullable<PreparedTask['conversation']>;
}

// How often a run waiting for the workshop's pending changes looks again.
const CHANGES_POLL_MS = 30_000;

// Runs `fn` in the branch's workshop, one run at a time: the next one waits.
// So does a run while the workshop has changes nobody sent yet (part 6):
// ronin's own run would throw them away. It says so in the workshop
// (`wanted`, #1028), and the tick has them kept apart.
export async function inWorkshop<T>(branch: string, checkout: WorkshopCheckout, purpose: string, fn: (workshop: Workshop) => Promise<T>): Promise<T> {
  const dir = workshopDirFor(branch);
  for (let told = false; ; told = true) {
    const state = await readState(dir);
    if (!state?.changes) break;

    if (!told) log.info(`taller ${branch}: ${purpose} espera a que se aparten los cambios sin enviar del compañero`);
    // Said again on each look: a run that went (a restart) stops asking.
    await writeFile(wantedFile(dir), JSON.stringify({ by: purpose, at: new Date().toISOString() }), { mode: 0o600 }).catch(() => {});
    await sleep(CHANGES_POLL_MS);
  }

  let result: T | undefined;
  await withResourceLock(lockOf(dir), 'wait', async () => {
    // Only a clone that stays keeps the tree a cut run left (ready()).
    const stays = (await host().fs.exists(join(dir, '.git'))) && (await checkoutLease(dir)) !== null;
    const user = await ready(dir, branch, checkout, purpose);
    const state = (await readState(dir)) ?? { branch, at: new Date().toISOString() };
    const agentDir = agentDirOf(homeOf(dir));
    await host().fs.mkdir(homeOf(dir), { recursive: true, mode: 0o711 });
    await host().fs.mkdir(agentDir, { recursive: true });
    const kept = state.session && (await sessionKept(state.session, agentDir)) ? state.session : null;
    await writeState(dir, { ...state, branch, at: new Date().toISOString() });

    let cut = false;
    try {
      result = await fn({
        dir,
        user,
        conversation: {
          resume: kept,
          ...(state.interrupted && stays ? { interrupted: true } : {}),
          dir: agentDir,
          onSession: async (session) => writeState(dir, { branch, session, at: new Date().toISOString() }),
        },
      });
    } catch (error) {
      cut = interruption(error);
      throw error;
    } finally {
      // Cut, the next run goes on from here; otherwise it starts from origin.
      const { interrupted: _, ...after } = (await readState(dir)) ?? { branch, at: new Date().toISOString() };
      await writeState(dir, cut ? { ...after, interrupted: true, at: new Date().toISOString() } : after);
    }
  });

  return result as T;
}

// The workshop to read in (#898, part 2), for the questions about a PR: its
// clone, brought to the branch on origin when nobody is working in it (as
// it is, when a run is), and the session the questions go on from.
export interface Reading {
  dir: string;
  user: AgentLease;
  // The agent's config, where its sessions are.
  agentDir: string;
  // The questions' copy, as it was left; or the branch's session, to fork.
  // Null for a branch without one: the first question reads the PR, and its
  // session becomes the branch's.
  resume: string | null;
  fork: boolean;
  // The branch's session when it opened: what a fork comes from.
  from: string | null;
}

// The PR's clone, brought to the branch on origin if nobody is working in
// it (`fresh`), as it is if a run is; made, once the run that makes it is done.
export async function workshopClone(branch: string, purpose: string): Promise<{ dir: string; user: AgentLease; fresh: boolean }> {
  const dir = workshopDirFor(branch);
  let user: AgentLease | null = null;
  const fresh = await withResourceLock(lockOf(dir), 'skip', async () => {
    user = await ready(dir, branch, { kind: 'pr-branch' }, purpose);
  });
  if (!fresh) user = (await host().fs.exists(join(dir, '.git'))) ? await checkoutLease(dir) : null;
  if (!user)
    await withResourceLock(lockOf(dir), 'wait', async () => {
      user = await ready(dir, branch, { kind: 'pr-branch' }, purpose);
    });

  // With pending changes (part 6) it stayed where they are, as when a run works in it.
  const changes = Boolean((await readState(dir))?.changes);

  return { dir, user: user!, fresh: fresh && Boolean(user) && !changes };
}

// The workshop's pending changes (part 6): who asked for them and the
// commit they go on top of; null when there are none.
export async function workshopChanges(dir: string): Promise<WorkshopState['changes'] | null> {
  return (await readState(dir))?.changes ?? null;
}

export async function markWorkshopChanges(dir: string, changes: WorkshopState['changes'] | null): Promise<void> {
  const { changes: _, ...rest } = (await readState(dir)) ?? { branch: '', at: new Date().toISOString() };
  await writeState(dir, changes ? { ...rest, changes } : rest);
  if (!changes) await host().fs.rm(wantedFile(dir), { force: true });
}

// The PRs of the active repo whose workshop a run of ronin waits for, held
// by changes not sent (#1028), with the run.
export async function wantedWorkshops(): Promise<Array<{ pr: number; by: string }>> {
  const wanted: Array<{ pr: number; by: string }> = [];
  for (const dir of await workshopDirs(activeRepo().worktreeBasePath)) {
    const state = await readState(dir);
    if (!state?.changes?.pr) continue;

    const asked = await readFile(wantedFile(dir), 'utf8').then(
      (text) => JSON.parse(text) as { by: string; at: string },
      () => null,
    );
    if (asked && Date.now() - Date.parse(asked.at) < 4 * CHANGES_POLL_MS) wanted.push({ pr: state.changes.pr, by: asked.by });
  }

  return wanted;
}

// `fn` holding the workshop, if no run is working in it: false if one is.
export async function whileWorkshopFree(dir: string, fn: () => Promise<void>): Promise<boolean> {
  return withResourceLock(lockOf(dir), 'skip', fn);
}

// The PR's clone up to date with origin, for whoever holds it
// (whileWorkshopFree): as it is when it has pending changes.
export async function readyHeldWorkshop(dir: string, branch: string, purpose: string): Promise<void> {
  await ready(dir, branch, { kind: 'pr-branch' }, purpose);
}

// Says an app runs from the workshop, or no longer does.
export async function markWorkshopApp(dir: string, on: boolean): Promise<void> {
  const state = (await readState(dir)) ?? null;
  if (!state && !on) return;

  const { app: _, ...rest } = state ?? { branch: '', at: new Date().toISOString() };
  await writeState(dir, on ? { ...rest, app: true } : rest);
}

export async function openWorkshop(branch: string, purpose: string): Promise<Reading> {
  const { dir, user } = await workshopClone(branch, purpose);

  const agentDir = agentDirOf(homeOf(dir));
  await host().fs.mkdir(homeOf(dir), { recursive: true, mode: 0o711 });
  await host().fs.mkdir(agentDir, { recursive: true });
  const state = (await readState(dir)) ?? { branch, at: new Date().toISOString() };
  const kept = (id: string | undefined) => (id ? sessionKept(id, agentDir) : Promise.resolve(false));
  const from = (await kept(state.session)) ? state.session! : null;
  await writeState(dir, { ...state, branch, at: new Date().toISOString() });
  const base = { dir, user, agentDir, from };
  if (from && state.questions?.from === from && (await kept(state.questions.session))) return { ...base, resume: state.questions.session, fork: false };

  return { ...base, resume: from, fork: Boolean(from) };
}

// What a reading's process left: its fork, as the questions' copy; or, on
// a branch that had no session, the branch's, unless a run made one since.
export async function keepReading(reading: Reading, session: string): Promise<void> {
  const state = (await readState(reading.dir)) ?? { branch: '', at: new Date().toISOString() };
  if (reading.from) {
    if (reading.fork) await writeState(reading.dir, { ...state, questions: { from: reading.from, session } });
  } else if (!state.session) await writeState(reading.dir, { ...state, session });
}

// A workshop being read is in use: the sweep's grace and the disk's order
// count from now.
export async function touchWorkshop(dir: string): Promise<void> {
  const state = await readState(dir);
  if (state) await writeState(dir, { ...state, at: new Date().toISOString() });
}

// Brings the clone to the branch on origin, if nobody is working in it.
export async function refreshWorkshop(dir: string, branch: string, purpose: string): Promise<boolean> {
  return withResourceLock(lockOf(dir), 'skip', async () => {
    await ready(dir, branch, { kind: 'pr-branch' }, purpose);
  });
}

async function workshopDirs(base: string): Promise<string[]> {
  const names = await readdir(base).catch(() => [] as string[]);

  return names.filter((name) => name.startsWith(PREFIX) && !name.endsWith('.agent')).map((name) => join(base, name));
}

// The whole workshop, its session too, when nobody is working in it.
async function removeWorkshop(dir: string, keepSession = false): Promise<boolean> {
  return withResourceLock(lockOf(dir), 'skip', async () => {
    await releaseCheckout(dir);
    await host().fs.rm(dir, { recursive: true, force: true });
    if (!keepSession) await host().fs.rm(homeOf(dir), { recursive: true, force: true });
  });
}

// A branch's workshop, if it has one and nobody is working in it: for a
// branch that never gets a PR (a plan, a spike, #996), gone once its run
// ends instead of waiting for the sweep. True if it went.
export async function removeBranchWorkshop(branch: string): Promise<boolean> {
  const dir = workshopDirFor(branch);
  if (!(await host().fs.exists(dir)) && !(await host().fs.exists(homeOf(dir)))) return false;

  return removeWorkshop(dir);
}

// What the companion left unsent on PR `pr`, which closed (#1028): on its
// branch apart, and the workshop free for the sweep. Returns that branch,
// or null if no workshop of the active repo had them.
export async function setAsideClosed(pr: number): Promise<string | null> {
  for (const dir of await workshopDirs(activeRepo().worktreeBasePath)) {
    const state = await readState(dir);
    if (state?.changes?.pr !== pr) continue;

    const kept = `${state.branch}-vivo`;
    const user = await checkoutLease(dir);
    await keepCommits({ dir, repo: activeRepo().productRepoPath, user }, { base: state.changes.base, branch: kept });
    await markWorkshopChanges(dir, null);

    return kept;
  }

  return null;
}

// The tick's, in the active repo: the workshops of branches without an open
// PR go, once nobody has used them for a while. Returns their branches.
export async function sweepWorkshops(open: OpenHead[], now = Date.now()): Promise<string[]> {
  const branches = new Set(open.map((pr) => pr.headRefName));
  const swept: string[] = [];
  for (const dir of await workshopDirs(activeRepo().worktreeBasePath)) {
    const state = await readState(dir);
    const idle = !state || now - Date.parse(state.at) > graceOf(state);
    // Unsent changes (part 6) stay until they're sent or discarded, or their
    // PR closes (setAsideClosed); `open` has only ronin's PRs.
    if ((state && branches.has(state.branch)) || !idle || state?.app || state?.changes) continue;

    if (await removeWorkshop(dir)) swept.push(state?.branch ?? dir);
  }

  // A session whose clone already went, and whose branch has no PR either.
  const names = await readdir(activeRepo().worktreeBasePath).catch(() => [] as string[]);
  for (const name of names.filter((n) => n.startsWith(PREFIX) && n.endsWith('.agent'))) {
    const dir = join(activeRepo().worktreeBasePath, name.slice(0, -'.agent'.length));
    if (await host().fs.exists(dir)) continue;

    const state = await readState(dir);
    if (state && (branches.has(state.branch) || now - Date.parse(state.at) <= graceOf(state))) continue;

    await host().fs.rm(homeOf(dir), { recursive: true, force: true });
  }

  return swept;
}

async function sizeKb(dir: string): Promise<number> {
  const { stdout } = await host().exec('du', ['-sk', dir]);

  return Number(stdout.split(/\s/)[0]) || 0;
}

// The scheduler's, over every repo: past `limitGb`, the clones used least
// recently go until the rest fit. Their sessions stay, for the next run on
// the branch to resume in a new clone. Returns the clones it took.
export async function pruneWorkshops(limitGb = config.workshopDiskGb): Promise<string[]> {
  const all: Array<{ dir: string; kb: number; at: number; repo: Awaited<ReturnType<typeof loadRepos>>[number] }> = [];
  for (const entry of await loadRepos()) {
    await withActiveRepo(entry, async () => {
      for (const dir of await workshopDirs(activeRepo().worktreeBasePath)) {
        const state = await readState(dir);
        if (state?.app || state?.changes) continue;

        all.push({ dir, kb: await sizeKb(dir).catch(() => 0), at: state ? Date.parse(state.at) : 0, repo: entry });
      }
    });
  }

  let total = all.reduce((sum, w) => sum + w.kb, 0);
  const limitKb = limitGb * 1024 * 1024;
  const pruned: string[] = [];
  for (const w of all.sort((a, b) => a.at - b.at)) {
    if (total <= limitKb) break;

    const gone = await withActiveRepo(w.repo, () => removeWorkshop(w.dir, true)).catch((error) => {
      log.error(`taller: no se pudo borrar ${w.dir}`, error);
      return false;
    });
    if (!gone) continue;

    total -= w.kb;
    pruned.push(w.dir);
  }

  return pruned;
}
