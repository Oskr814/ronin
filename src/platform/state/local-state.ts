import { readFile, rm } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { acquireLock } from '../workers/worker-launch.js';
import { config } from '../config/config.js';
import { activeRepo, currentRepo } from '../agents/repo-context.js';
import { getDb } from '../db/db.js';
import { release, tryTake } from '../locks/locks-db.js';
import { readStateDb, writeStateDb } from './local-state-db.js';
import { writeFileAtomic } from '../fs/atomic-json.js';

// Per-machine cache, never the source of truth for anything GitHub or the
// model already track, so a missing/corrupt file is always safe to treat as
// empty. claimedIssues is left from the claim by label, which the model
// keeps since #501's B2c (works.runner_id). Never committed (see .gitignore). With
// DATABASE_URL (#235, stage 3.3), it's rows of repo_state instead
// (local-state-db.ts), one per entry.
export interface CiHostingState {
  since?: string;
  label?: string;
  seen: string[];
  // Runs already sent again once: one whose workflow doesn't ask for the
  // runner by the variable fails the same way again, and isn't sent a
  // second time.
  rerun?: number[];
}

export interface LocalState {
  claimedIssues: number[];
  // PR number -> consecutive-tick count of "checks still pending" — kept
  // here instead of as a GitHub label because its limit (tens of ticks) would
  // otherwise mean a label swap every tick, flooding the issue's activity
  // timeline. Losing this on a process restart just means the wait starts
  // over with full patience, never less — harmless either way.
  checksPendingCounts: Record<string, number>;
  // PR number -> last head SHA an external-review run actually completed
  // for — see docs/superpowers/specs/2026-08-20-external-pr-review-design.md.
  // A PR with no entry (or a stale one) is due for a fresh review next tick.
  lastReviewedSha: Record<string, string>;
  // PR number -> last head SHA of one of ronin's own PRs the internal review
  // (#194, domains/review/internal.ts) is done with, its fixes included:
  // auto-merge waits until it's the head's.
  internalReviewedSha: Record<string, string>;
  // PR number -> head SHA whose internal review failed: not retried every
  // tick on the same commit (a new one does get its review), and auto-merge
  // keeps waiting, so a person merges it.
  internalReviewFailed: Record<string, string>;
  // Set once the PRs that were already open when the internal review
  // arrived got recorded as reviewed on their head, so only new work goes
  // through it (seedInternalReviews). Undefined means "never seeded".
  internalReviewSeeded?: boolean;
  // PR number -> failure signature (failure-signature.ts) -> how many times
  // its checks were seen failing that way. Never reset on a green run, like
  // fabro's circuit breaker: "fix, pass, break the same way again" is still
  // not converging. Losing it only means more patience, never less — the
  // attempts label keeps the hard limit (docs/BLOCKING.md).
  failureSignatures: Record<string, Record<string, number>>;
  // App → the night (local date) its nightly exploration was last started.
  // One start per app per night, success or not: a run that fails must not
  // be relaunched every tick until morning — see domains/explorations/schedule.ts.
  nightlyExploration: Record<string, string>;
  // Comments ronin is done with ("issue-<id>"/"review-<id>" -> when) —
  // tracked here rather than by ronin's 👀 on them, which only says "got
  // it" (see processed-comments.ts).
  processedComments: Record<string, string>;
  // The last pass of the automatic deploy (#353, domains/deploys/auto.ts):
  // the batch it published, or why the repo isn't deploying on its own.
  autoDeploy?: AutoDeployState;
  // ronin hosting the repo's CI while its Actions minutes are out (#474,
  // domains/ci/quota.ts): since when, with which runner label, and the
  // failed workflow runs already looked at.
  ciHosting?: CiHostingState;
  // Issue or PR number -> why ronin last blocked it (notifier.ts), for the
  // dashboard (#65). Today the reason only goes out by
  // email and to the log. Shown only while the item has ronin:blocked, so
  // unblocking doesn't need to clear it; old entries are pruned by age.
  blocks: Record<string, BlockRecord>;
  // Issues ronin or the dashboard created that still have to be put in a
  // Linear project or cycle, once the sync creates them there (#101,
  // platform/linear/linear-assign.ts).
  linearPending: LinearPending[];
  // Slice PRs that already got ronin:auto-merge by default (auto-merge.ts's
  // labelNewSlicePrs), so taking it off sticks. Undefined means "never
  // seeded": the PRs open then are recorded without the label, so turning
  // this on doesn't merge what was already waiting for review.
  autoMergeDefaulted?: number[];
  // PR number -> the approval given in ronin to a PR GitHub doesn't let its
  // approver approve (#658: one's own, in personal mode): the head it was
  // given on, who and when. Auto-merge, the merge and a spec's start count
  // it while the PR is still on that head, like an approval on GitHub.
  ownApprovals: Record<string, OwnApproval>;
  // Whether the repo runs CI (it has a GitHub Actions workflow), and when
  // that was read: each tick is a process of its own, and asks again only
  // once it's old (rememberedRepoCi).
  repoCi?: { at: string; value: boolean };
}

export interface OwnApproval {
  sha: string;
  by: string;
  at: string;
}

export interface AutoDeployState {
  at: string;
  // Why no batch went out, in words; null when nothing stood in the way.
  problem: string | null;
  // The last batch it published.
  tag?: string;
}

export interface LinearPending {
  number: number;
  // Set whatever the Linear issue already has (a choice made in the dashboard)…
  projectId?: string;
  cycleId?: string;
  // …or only if it has no project yet: the exploration's (name or id, from
  // repos.json), or the one of the issue it came from.
  projectName?: string;
  fromIssue?: number;
  since: string;
  attempts?: number;
}

export interface BlockRecord {
  reason: string;
  url: string;
  prUrl?: string;
  excerpt?: string;
  at: string;
}

// Serializes the read-modify-write span around this file: tick() runs
// several issues' pipelines concurrently (see concurrency.ts), and the event
// handlers (apps/api/webhooks/handler.ts) are other processes writing it alongside the
// tick. This file's own read-then-write functions below would otherwise race — two callers
// can both read before either writes, and the second write silently clobbers
// the first's update. Inside the process a promise queue; across processes a
// lock file next to the state, held only for that quick span (label
// reads/writes, never the long `claude -p` run). With the database, that
// lock is a row of the locks table (one per repo, with a lease), not a
// transaction: the span includes GitHub calls, and a transaction must never
// stay open across them.
const STATE_LOCK_POLL_MS = 50;
const STATE_LOCK = 'local-state';
let queue: Promise<unknown> = Promise.resolve();
export function withLocalStateLock<T>(fn: () => Promise<T>): Promise<T> {
  const locked = async () => {
    const db = getDb();
    if (db) {
      const scope = currentRepo()?.productRepo ?? '';
      while (!(await tryTake(db, scope, STATE_LOCK))) await sleep(STATE_LOCK_POLL_MS);
      try {
        return await fn();
      } finally {
        await release(db, scope, STATE_LOCK);
      }
    }
    const lock = `${config.localStatePath}.lock`;
    while (!(await acquireLock(lock))) await sleep(STATE_LOCK_POLL_MS);
    try {
      return await fn();
    } finally {
      await rm(lock, { force: true });
    }
  };
  const result = queue.then(locked, locked);
  queue = result.then(
    () => {},
    () => {},
  );
  return result;
}

// Namespaced per active repo so an issue #12 in one repo.json entry never
// shares claimedIssues/checksPendingCounts with a #12 in another — see
// docs/superpowers/specs/2026-08-19-multi-repo-pat-auth-design.md §4.
export function statePath(repo = activeRepo().productRepo): string {
  return `${config.localStatePath}.${repo.replaceAll('/', '-')}.json`;
}

export async function readLocalState(): Promise<LocalState> {
  const db = getDb();
  return db ? readStateDb(db, activeRepo().productRepo) : readStateFile(statePath());
}

// The file of a repo, whatever the backend: for the import to the database.
export async function readStateFile(path: string): Promise<LocalState> {
  try {
    const raw = JSON.parse(await readFile(path, 'utf8')) as Partial<LocalState>;
    return {
      claimedIssues: raw.claimedIssues ?? [],
      checksPendingCounts: raw.checksPendingCounts ?? {},
      lastReviewedSha: raw.lastReviewedSha ?? {},
      internalReviewedSha: raw.internalReviewedSha ?? {},
      internalReviewFailed: raw.internalReviewFailed ?? {},
      ...(raw.internalReviewSeeded ? { internalReviewSeeded: true } : {}),
      failureSignatures: raw.failureSignatures ?? {},
      nightlyExploration: raw.nightlyExploration ?? {},
      processedComments: raw.processedComments ?? {},
      blocks: raw.blocks ?? {},
      linearPending: raw.linearPending ?? [],
      ownApprovals: raw.ownApprovals ?? {},
      ...(raw.autoMergeDefaulted ? { autoMergeDefaulted: raw.autoMergeDefaulted } : {}),
      ...(raw.autoDeploy ? { autoDeploy: raw.autoDeploy } : {}),
      ...(raw.ciHosting ? { ciHosting: raw.ciHosting } : {}),
      ...(raw.repoCi ? { repoCi: raw.repoCi } : {}),
    };
  } catch {
    return {
      claimedIssues: [],
      checksPendingCounts: {},
      lastReviewedSha: {},
      internalReviewedSha: {},
      internalReviewFailed: {},
      failureSignatures: {},
      nightlyExploration: {},
      processedComments: {},
      blocks: {},
      linearPending: [],
      ownApprovals: {},
    };
  }
}

// Written aside and renamed into place: another process reading it meanwhile
// sees the old file or the new one, never half of one — which readLocalState
// would take for an empty state, and the next write would persist.
export async function writeLocalState(state: LocalState): Promise<void> {
  const db = getDb();
  if (db) return writeStateDb(db, activeRepo().productRepo, state);
  await writeFileAtomic(statePath(), JSON.stringify(state, null, 2));
}

export async function incrementChecksPendingCount(prNumber: number): Promise<number> {
  return withLocalStateLock(async () => {
    const state = await readLocalState();
    const next = (state.checksPendingCounts[prNumber] ?? 0) + 1;
    state.checksPendingCounts[prNumber] = next;
    await writeLocalState(state);
    return next;
  });
}

export async function resetChecksPendingCount(prNumber: number): Promise<void> {
  return withLocalStateLock(async () => {
    const state = await readLocalState();
    if (!(prNumber in state.checksPendingCounts)) return;
    delete state.checksPendingCounts[prNumber];
    await writeLocalState(state);
  });
}

// How many times, this one included, the PR's checks failed with this signature.
export async function recordFailureSignature(prNumber: number, hash: string): Promise<number> {
  return withLocalStateLock(async () => {
    const state = await readLocalState();
    const seen = state.failureSignatures[prNumber] ?? {};
    seen[hash] = (seen[hash] ?? 0) + 1;
    state.failureSignatures[prNumber] = seen;
    await writeLocalState(state);
    return seen[hash];
  });
}

// One sighting back, for an attempt that didn't get to run.
export async function forgetFailureSignature(prNumber: number, hash: string): Promise<void> {
  return withLocalStateLock(async () => {
    const state = await readLocalState();
    const seen = state.failureSignatures[prNumber];
    if (!seen?.[hash]) return;
    if (seen[hash] > 1) seen[hash] -= 1;
    else delete seen[hash];
    await writeLocalState(state);
  });
}

// Called with every open ronin PR, so a merged or closed one drops out.
export async function pruneFailureSignatures(openPrNumbers: number[]): Promise<void> {
  return withLocalStateLock(async () => {
    const state = await readLocalState();
    const keep = new Set(openPrNumbers.map(String));
    const stale = Object.keys(state.failureSignatures).filter((key) => !keep.has(key));
    if (stale.length === 0) return;
    for (const key of stale) delete state.failureSignatures[key];
    await writeLocalState(state);
  });
}

export async function getLastReviewedSha(prNumber: number): Promise<string | undefined> {
  const state = await readLocalState();
  return state.lastReviewedSha[prNumber];
}

// Without this, lastReviewedSha grows one permanent entry per external PR
// ever reviewed — nothing else ever deletes from it. Called from
// findPrsNeedingReview with the currently-open external PR numbers, so
// merged/closed PRs drop out as a side effect of every discovery run (no
// separate cron needed).
export async function pruneLastReviewedSha(openPrNumbers: number[]): Promise<void> {
  return withLocalStateLock(async () => {
    const state = await readLocalState();
    const keep = new Set(openPrNumbers.map(String));
    for (const key of Object.keys(state.lastReviewedSha)) {
      if (!keep.has(key)) delete state.lastReviewedSha[key];
    }
    await writeLocalState(state);
  });
}

export async function setLastReviewedSha(prNumber: number, sha: string): Promise<void> {
  return withLocalStateLock(async () => {
    const state = await readLocalState();
    state.lastReviewedSha[prNumber] = sha;
    await writeLocalState(state);
  });
}

// The approvals given in ronin (#658), by PR number.
export async function getOwnApprovals(): Promise<Record<string, OwnApproval>> {
  return (await readLocalState()).ownApprovals;
}

// One's own PR approved from the tablero, on the head it was looked at on.
export async function recordOwnApproval(prNumber: number, approval: OwnApproval): Promise<void> {
  return withLocalStateLock(async () => {
    const state = await readLocalState();
    state.ownApprovals[prNumber] = approval;
    await writeLocalState(state);
  });
}

// Merged or closed: its approval goes too.
export async function forgetOwnApproval(prNumber: number): Promise<void> {
  return withLocalStateLock(async () => {
    const state = await readLocalState();
    if (!state.ownApprovals[prNumber]) return;
    delete state.ownApprovals[prNumber];
    await writeLocalState(state);
  });
}

// Whether the PR is approved in ronin on its head now: a new push leaves the
// approval behind, as GitHub's own does.
export const approvedHere = (approvals: Record<string, OwnApproval>, pr: { number: number; headRefOid?: string }) =>
  Boolean(pr.headRefOid) && approvals[pr.number]?.sha === pr.headRefOid;

// Per PR, the head SHA the internal review is done with, and the one it
// failed on.
export async function getInternalReviews(): Promise<{ reviewed: Record<string, string>; failed: Record<string, string>; seeded: boolean }> {
  const state = await readLocalState();
  return { reviewed: state.internalReviewedSha, failed: state.internalReviewFailed, seeded: state.internalReviewSeeded === true };
}

// The first time only: the PRs open then count as reviewed on their head,
// so the internal review starts with new work instead of going back over
// (and force-pushing to) PRs people may already be reviewing. A later
// commit on one of them does get its review.
export async function seedInternalReviews(open: Array<{ number: number; headRefOid: string }>): Promise<void> {
  return withLocalStateLock(async () => {
    const state = await readLocalState();
    if (state.internalReviewSeeded) return;
    for (const pr of open) state.internalReviewedSha[pr.number] ??= pr.headRefOid;
    state.internalReviewSeeded = true;
    await writeLocalState(state);
  });
}

export async function setInternalReview(prNumber: number, outcome: { reviewed: string } | { failed: string }): Promise<void> {
  return withLocalStateLock(async () => {
    const state = await readLocalState();
    if ('reviewed' in outcome) {
      state.internalReviewedSha[prNumber] = outcome.reviewed;
      delete state.internalReviewFailed[prNumber];
    } else {
      state.internalReviewFailed[prNumber] = outcome.failed;
    }
    await writeLocalState(state);
  });
}

// The internal review asked for again from the tablero (#491): its head is
// due again.
export async function clearInternalReviewFailure(prNumber: number): Promise<void> {
  return withLocalStateLock(async () => {
    const state = await readLocalState();
    delete state.internalReviewFailed[prNumber];
    await writeLocalState(state);
  });
}

// Like pruneLastReviewedSha, with the open PRs the tick already listed.
export async function pruneInternalReviewedSha(openPrNumbers: number[]): Promise<void> {
  return withLocalStateLock(async () => {
    const state = await readLocalState();
    const keep = new Set(openPrNumbers.map(String));
    for (const record of [state.internalReviewedSha, state.internalReviewFailed]) {
      for (const key of Object.keys(record)) if (!keep.has(key)) delete record[key];
    }
    await writeLocalState(state);
  });
}

export async function getNightlyExploration(): Promise<Record<string, string>> {
  return (await readLocalState()).nightlyExploration;
}

export async function setNightlyExploration(appName: string, night: string): Promise<void> {
  return withLocalStateLock(async () => {
    const state = await readLocalState();
    state.nightlyExploration[appName] = night;
    await writeLocalState(state);
  });
}

export async function getAutoDeploy(): Promise<AutoDeployState | undefined> {
  return (await readLocalState()).autoDeploy;
}

export async function setAutoDeploy(next: AutoDeployState): Promise<void> {
  return withLocalStateLock(async () => {
    const state = await readLocalState();
    // The last batch stays known until another goes out.
    const tag = next.tag ?? state.autoDeploy?.tag;
    state.autoDeploy = { ...next, ...(tag ? { tag } : {}) };
    await writeLocalState(state);
  });
}

export async function getCiHosting(): Promise<CiHostingState> {
  return (await readLocalState()).ciHosting ?? { seen: [] };
}

export async function setCiHosting(next: CiHostingState): Promise<void> {
  return withLocalStateLock(async () => {
    const state = await readLocalState();
    state.ciHosting = next;
    await writeLocalState(state);
  });
}

// Whether `repo` runs CI, from what a tick before read if it's younger than
// `ttlMs`; otherwise `read` asks GitHub, and its answer is kept for the
// next ticks. null from `read`: it couldn't tell, and nothing is kept (a
// repo that can't be read runs CI, as before). Outside that repo's run
// (another repo, the dashboard), it's asked every time.
export const REPO_CI_TTL_MS = 10 * 60_000;

export async function rememberedRepoCi(repo: string, read: () => Promise<boolean | null>, ttlMs = REPO_CI_TTL_MS, now = Date.now()): Promise<boolean> {
  if (currentRepo()?.productRepo !== repo) return (await read()) ?? true;
  const known = (await readLocalState()).repoCi;
  if (known && now - Date.parse(known.at) < ttlMs) return known.value;
  const value = await read();
  if (value === null) return true;
  await withLocalStateLock(async () => {
    const state = await readLocalState();
    state.repoCi = { at: new Date(now).toISOString(), value };
    await writeLocalState(state);
  });
  return value;
}

export async function getAutoMergeDefaulted(): Promise<number[] | undefined> {
  return (await readLocalState()).autoMergeDefaulted;
}

// Only the open ones are kept: a closed PR never comes back.
export async function setAutoMergeDefaulted(prNumbers: number[]): Promise<void> {
  return withLocalStateLock(async () => {
    const state = await readLocalState();
    state.autoMergeDefaulted = prNumbers;
    await writeLocalState(state);
  });
}

export async function getProcessedComments(): Promise<Set<string>> {
  return new Set(Object.keys((await readLocalState()).processedComments));
}

// Entries older than `maxAgeMs` go: a comment that old counts as done anyway
// (see processed-comments.ts).
export async function recordProcessedComment(key: string, maxAgeMs: number): Promise<void> {
  return withLocalStateLock(async () => {
    const state = await readLocalState();
    const now = Date.now();
    state.processedComments[key] = new Date(now).toISOString();
    for (const [k, at] of Object.entries(state.processedComments)) {
      if (now - Date.parse(at) > maxAgeMs) delete state.processedComments[k];
    }
    await writeLocalState(state);
  });
}

export async function getBlocks(): Promise<LocalState['blocks']> {
  return (await readLocalState()).blocks;
}

// The latest block of an item replaces the one before. Entries older than
// `maxAgeMs` go, like processedComments: an item blocked that long ago has
// long been unblocked or closed.
// `item`: the issue's or PR's number, or another tracker's key (ENG-12).
export async function recordBlock(item: number | string, block: BlockRecord, maxAgeMs: number): Promise<void> {
  return withLocalStateLock(async () => {
    const state = await readLocalState();
    state.blocks[item] = block;
    const now = Date.parse(block.at);
    for (const [k, b] of Object.entries(state.blocks)) {
      if (now - Date.parse(b.at) > maxAgeMs) delete state.blocks[k];
    }
    await writeLocalState(state);
  });
}
