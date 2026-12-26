import { setTimeout as sleep } from 'node:timers/promises';
import { activeRepo, currentRepo } from '../agents/repo-context.js';
import { getDb } from '../db/db.js';
import { release, tryTake } from '../locks/locks-db.js';
import { readStateDb, writeStateDb } from './local-state-db.js';
import type { AutoDeployState, BlockRecord, LabelsImported, LocalState, OwnApproval } from './local-state-types.js';

// The state's shape is in local-state-types.ts.
export type { AutoDeployState, BlockCheck, BlockRecord, LabelsImported, LocalState, OwnApproval } from './local-state-types.js';

// Serializes the read-modify-write span of a repo's state: tick() runs
// several issues' pipelines concurrently (see concurrency.ts), and the event
// handlers (apps/api/webhooks/handler.ts) are other processes writing it
// alongside the tick. Two callers could both read before either writes, and
// the second write would clobber the first's update. Inside the process a
// promise queue; across processes a row of the locks table (one per repo,
// with a lease), not a transaction: the span includes GitHub calls, and a
// transaction must never stay open across them.
const STATE_LOCK_POLL_MS = 50;
const STATE_LOCK = 'local-state';
let queue: Promise<unknown> = Promise.resolve();
export function withLocalStateLock<T>(fn: () => Promise<T>): Promise<T> {
  const locked = async () => {
    const db = getDb();
    const scope = currentRepo()?.productRepo ?? '';
    while (!(await tryTake(db, scope, STATE_LOCK))) await sleep(STATE_LOCK_POLL_MS);
    try {
      return await fn();
    } finally {
      await release(db, scope, STATE_LOCK);
    }
  };
  const result = queue.then(locked, locked);
  queue = result.then(
    () => {},
    () => {},
  );
  return result;
}

// Each repo's own (repo_state): an issue #12 in one repo never shares
// claimedIssues/checksPendingCounts with a #12 in another.
export async function readLocalState(): Promise<LocalState> {
  return readStateDb(getDb(), activeRepo().productRepo);
}

export async function writeLocalState(state: LocalState): Promise<void> {
  await writeStateDb(getDb(), activeRepo().productRepo, state);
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

const FIX_REPORT_MAX = 600;

// What a run that tried to fix the PR's checks reported.
export async function recordFixReport(prNumber: number, summary: string): Promise<void> {
  return withLocalStateLock(async () => {
    const state = await readLocalState();
    state.fixReports[prNumber] = [...(state.fixReports[prNumber] ?? []), summary.slice(0, FIX_REPORT_MAX)];
    await writeLocalState(state);
  });
}

export async function fixReportsOf(prNumber: number): Promise<string[]> {
  return (await readLocalState()).fixReports[prNumber] ?? [];
}

// Called with every open ronin PR, so a merged or closed one drops out.
export async function pruneFailureSignatures(openPrNumbers: number[]): Promise<void> {
  return withLocalStateLock(async () => {
    const state = await readLocalState();
    const keep = new Set(openPrNumbers.map(String));
    const kept = [state.failureSignatures, state.fixReports];
    const stale = kept.flatMap((byPr) => Object.keys(byPr)).filter((key) => !keep.has(key));
    if (stale.length === 0) return;
    for (const byPr of kept) for (const key of stale) delete byPr[key];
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
// failed on; `unfixed`, the one where it left a bug or a risk it couldn't fix (#1450).
export async function getInternalReviews(): Promise<{
  reviewed: Record<string, string>;
  failed: Record<string, string>;
  unfixed: Record<string, string>;
  seeded: boolean;
}> {
  const state = await readLocalState();
  return {
    reviewed: state.internalReviewedSha,
    failed: state.internalReviewFailed,
    unfixed: state.internalReviewUnfixed,
    seeded: state.internalReviewSeeded === true,
  };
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

export async function setInternalReview(prNumber: number, outcome: { reviewed: string; unfixed?: boolean } | { failed: string }): Promise<void> {
  return withLocalStateLock(async () => {
    const state = await readLocalState();
    if ('reviewed' in outcome) {
      state.internalReviewedSha[prNumber] = outcome.reviewed;
      delete state.internalReviewFailed[prNumber];
      if (outcome.unfixed) state.internalReviewUnfixed[prNumber] = outcome.reviewed;
      else delete state.internalReviewUnfixed[prNumber];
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
    for (const record of [state.internalReviewedSha, state.internalReviewFailed, state.internalReviewUnfixed]) {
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

// Whether the repo's labels of this kind are already in the model (#970).
export async function labelsImported(kind: LabelsImported): Promise<boolean> {
  return ((await readLocalState()).labelsImported ?? []).includes(kind);
}

export async function markLabelsImported(kind: LabelsImported): Promise<void> {
  return withLocalStateLock(async () => {
    const state = await readLocalState();
    state.labelsImported = [...new Set([...(state.labelsImported ?? []), kind])];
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
