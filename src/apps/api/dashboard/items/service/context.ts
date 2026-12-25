import { approvedHere, getInternalReviews, getOwnApprovals, type OwnApproval } from '@platform/state/local-state.js';
import { log } from '@platform/logger.js';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import { getDb } from '@platform/db/db.js';
import type { Access } from '@domains/access/types.js';
import { can } from '@domains/access/team.js';
import { visibleRepos, visibleRuns } from '@domains/access/visible.js';
import { HISTORY_DAYS, itemKey } from '@platform/agents/runs.js';
import { autoMergeOf } from '@domains/model/pr-flags.js';
import { stuckWritesOf } from '@domains/model/stuck-writes.js';
import type { StuckWrites } from '@domains/model/types.js';
import { readPreviewOf } from '@domains/previews/preview.js';
import { itemDetail, movingPr, previewPrOf, refNumbers, resolveItem, sliceOfIssue, stuckScope } from '../detail.js';
import type { Discussion, ItemRef, PreviewDetail, RepoGithub } from '../types.js';
import { prFiles, warmPrFiles } from '../files.js';
import { itemKindOf } from '../issue-doc.js';
import { repoGithub } from '../github.js';
import { itemRunKeys } from '../list.js';
import { pageRepo, pendingTrackerIssue } from '../tracker.js';
import { importStateOf } from './import-state.js';
import { closedSlice, closedWork } from '../works.js';
import { roninBranchOf } from '@platform/git/ronin-branch.js';

// An item by its dashboard id, with what GitHub and ronin have on it.

// An issue or PR of a repo in repos.json: what it is, and when one of its
// runs last started or ended. Null for an item that isn't one (a release's entry in Novedades).
export async function itemRef(access: Access, id: string) {
  const match = /^(.+)#(\d+)$/.exec(id);
  if (!match) return workRef(access, id);
  const entry = (await visibleRepos(access)).find((repo) => repo.productRepo === match[1]);
  if (!entry) return null;
  const gh = await repoGithub(entry);
  const keys = itemRunKeys(id, gh);
  const runs = (await visibleRuns(access, HISTORY_DAYS)).filter((run) => keys.includes(itemKey(run)));
  const changedSince = Math.max(0, ...runs.map((run) => Date.parse(run.endedAt ?? run.startedAt)));
  const runKind = runs[0] ? (runs[0].issueNumber !== undefined ? 'issue' : 'pr') : undefined;
  // Neither listed nor run on lately (opened by its number): the integrations say what it is.
  const number = Number(match[2]);
  const ref = resolveItem(number, gh, runKind) ?? resolveItem(number, undefined, (await itemKindOf(entry.productRepo, number)) ?? undefined);
  return ref && { entry, ref, gh, changedSince };
}

// A work of another tracker by its dashboard id (`<workspace>/ENG-12`;
// #501, B5b): found among the open works of the repos the person sees,
// with its moving PR (its lowest open slice's, as the sidebar shows it).
export async function workRef(access: Access, id: string) {
  for (const entry of await visibleRepos(access)) {
    const gh = await repoGithub(entry);
    const work = gh?.issues.find((w) => w.id === id);
    if (!gh || !work?.tracker) continue;
    const open = new Set(gh.prs.map((p) => p.number));
    const pr = movingPr(work, open);
    // Its runs record its work (B6b).
    const keys = [...itemRunKeys(id, gh), ...(pr !== undefined ? [`${entry.productRepo}#${pr}`] : [])];
    const runs = (await visibleRuns(access, HISTORY_DAYS)).filter((run) => keys.includes(itemKey(run)));
    const changedSince = Math.max(0, ...runs.map((run) => Date.parse(run.endedAt ?? run.startedAt)));
    const ref: ItemRef = { kind: 'work', id, key: work.key, tracker: work.tracker, ...(pr !== undefined ? { pr } : {}) };
    return { entry, ref, gh, changedSince };
  }

  return (await sliceIssueRef(access, id)) ?? (await closedWorkRef(access, id)) ?? pendingWorkRef(access, id);
}

// A slice's issue in another tracker (#1002): its page, with the slice's
// PR, and never one to delegate (it's its work's).
async function sliceIssueRef(access: Access, id: string) {
  for (const entry of await visibleRepos(access)) {
    const gh = await repoGithub(entry);
    const found = sliceOfIssue(gh, id);
    if (!gh || !found) continue;
    const pr = found.slice.prNumber ?? undefined;
    const keys = [...itemRunKeys(found.work.id, gh), ...(pr !== undefined ? [`${entry.productRepo}#${pr}`] : [])];
    const runs = (await visibleRuns(access, HISTORY_DAYS)).filter((run) => keys.includes(itemKey(run)));
    const changedSince = Math.max(0, ...runs.map((run) => Date.parse(run.endedAt ?? run.startedAt)));
    const ref: ItemRef = { kind: 'work', id, key: found.slice.issue.key, tracker: found.slice.issue.tracker, ...(pr !== undefined ? { pr } : {}) };

    return { entry, ref, gh, changedSince };
  }

  return null;
}

// A work that's done or discarded, or a slice's issue of one: its page still opens from a link (its
// portal request's, the person's followed ones), with its last PR.
async function closedWorkRef(access: Access, id: string) {
  const db = getDb();
  const repos = await visibleRepos(access);
  const seen = repos.map((r) => r.productRepo);
  const work = (await closedWork(db, id, seen)) ?? (await closedSlice(db, id, seen));
  const entry = work && repos.find((r) => r.productRepo === work.repo);
  if (!work || !entry) return null;

  const gh = await repoGithub(entry);
  const keys = [...itemRunKeys(id, gh), ...(work.pr !== undefined ? [`${entry.productRepo}#${work.pr}`] : [])];
  const runs = (await visibleRuns(access, HISTORY_DAYS)).filter((run) => keys.includes(itemKey(run)));
  const changedSince = Math.max(0, ...runs.map((run) => Date.parse(run.endedAt ?? run.startedAt)));
  const ref: ItemRef = { kind: 'work', id, key: work.key, tracker: work.tracker, ...(work.pr !== undefined ? { pr: work.pr } : {}) };

  return { entry, ref, gh, changedSince };
}

// `<workspace>/ENG-12`: a tracker's key, after its workspace.
const PENDING_ID = /^([\w-]+)\/([A-Za-z][A-Za-z0-9_]*-\d+)$/;

// An open issue of a workspace's tracker the model doesn't have yet (#699):
// its page, with the id it'll keep once delegated, in the repo pageRepo says.
async function pendingWorkRef(access: Access, id: string) {
  const match = PENDING_ID.exec(id);
  if (!match) return null;
  const repos = await visibleRepos(access);
  const found = await pendingTrackerIssue(repos, match[1], match[2]);
  if (!found) return null;

  const { own, repo } = pageRepo(found, (r) => can(access, r, 'acciones'));
  const entry = repos.find((r) => r.productRepo === own);
  if (!entry) return null;

  const ref: ItemRef = {
    kind: 'work',
    id,
    key: found.key,
    tracker: found.tracker,
    pending: { workspace: match[1], repos: found.repos, ...(repo ? { repo } : {}), closed: found.closed },
  };
  return { entry, ref, gh: await repoGithub(entry), changedSince: 0 };
}

// The item, with what GitHub has on it.
export async function itemContext(access: Access, id: string) {
  const ctx = await itemRef(access, id);
  if (!ctx) return ctx;
  const [read, internal, preview, stuckWrites, own, autoMerge, imports] = await Promise.all([
    itemDetail(ctx.entry, ctx.ref, ctx.changedSince),
    internalReviewOn(ctx),
    previewOn(ctx),
    stuckWritesOn(ctx),
    ownApprovalOn(ctx),
    autoMergeOn(ctx),
    importStateOf(ctx.entry.productRepo, ctx.ref, ctx.gh),
  ]);
  const pr = read.pr && { ...(own ? approvedIn(read.pr, own) : read.pr), autoMerge };
  return {
    ...ctx,
    detail: {
      ...read,
      ...(pr ? { pr } : {}),
      ...(internal === 'failed' ? { internalReviewFailed: true } : {}),
      ...(internal === 'pending' ? { internalReviewPending: true } : {}),
      ...(preview ? { preview } : {}),
      ...(stuckWrites.length ? { stuckWrites } : {}),
      ...imports,
    },
  };
}

// The issue's and its PR's (or the PR's and its issue's) writes that didn't
// go out, from the model (#501, §7).
async function stuckWritesOn(ctx: { entry: RepoEntry; ref: ItemRef }): Promise<StuckWrites[]> {
  const db = getDb();
  const numbers = refNumbers(ctx.ref);
  try {
    return await stuckWritesOf(db, ctx.entry.productRepo, stuckScope(ctx.ref));
  } catch (error) {
    log.error(`tablero: no se pudieron leer las escrituras trabadas de ${ctx.entry.productRepo} (${numbers.map((n) => `#${n}`).join(', ')})`, error);
    return [];
  }
}

// The preview of the item's PR (#518), with who to log in as and what was
// prepared.
async function previewOn(ctx: { entry: RepoEntry; ref: ItemRef; gh?: RepoGithub }): Promise<PreviewDetail | null> {
  const prNumber = previewPrOf(ctx.ref, ctx.gh);
  if (prNumber === undefined) return null;
  try {
    const state = await withActiveRepo(ctx.entry, () => readPreviewOf(prNumber));
    if (!state) return null;
    return {
      prNumber,
      ...(state.status === 'paused' ? { paused: true } : {}),
      users: state.users ?? [],
      ...(state.data ? { data: state.data } : {}),
      ...(state.args ? { args: state.args } : {}),
      ...(state.timings ? { timings: state.timings } : {}),
      ...(state.check ? { check: state.check } : {}),
      ...(state.crashed ? { crashed: state.crashed } : {}),
    };
  } catch (error) {
    log.error(`tablero: no se pudo leer la preview de ${ctx.entry.productRepo}#${prNumber}`, error);
    return null;
  }
}

// The files of the item's PR: a PR's own, an issue's moving PR's. Null for
// an item with no PR.
export async function filesContext(access: Access, id: string) {
  const ctx = await itemRef(access, id);
  if (!ctx) return null;
  const prNumber = ctx.ref.kind === 'pr' ? ctx.ref.number : ctx.ref.pr;
  if (prNumber === undefined) return null;
  return { entry: ctx.entry, prNumber, files: await prFiles(ctx.entry, prNumber, ctx.changedSince) };
}

// The item's issue, for a spec's conversation (#772): a GitHub issue of the
// repo, or a work of another tracker, with its title and its work (none yet
// for a tracker's issue the model doesn't have: `ref.pending`). Null for a PR.
export async function issueOfItem(access: Access, id: string) {
  const ctx = await itemRef(access, id);
  if (!ctx || ctx.ref.kind === 'pr') return null;
  const ref = ctx.ref;
  const view = ref.kind === 'work' ? ctx.gh?.issues.find((w) => w.id === id) : ctx.gh?.issues.find((w) => w.number === ref.number);
  const title = view?.title ?? (ref.kind === 'issue' ? (ctx.gh?.openIssues.find((i) => i.number === ref.number)?.title ?? '') : '');

  return { entry: ctx.entry, ref, title, workId: view?.workId ?? null };
}

// The item's PR, without reading anything of it: a PR, or an issue's PR.
export async function prOfItem(access: Access, id: string) {
  const ctx = await itemRef(access, id);
  const prNumber = ctx ? (ctx.ref.kind === 'pr' ? ctx.ref.number : ctx.ref.pr) : undefined;
  return ctx && prNumber !== undefined ? { entry: ctx.entry, prNumber } : null;
}

// Opening a PR's page starts reading what Archivos and the decision bar
// will ask for (#504): its files and threads, with ronin's token, and the
// person's own (viewed files, pending review), with theirs, into the same
// caches. The first open of Archivos waited for GitHub, 1 to 1.6 s, and a
// decision now skips asking for the pending review (knownPending). In the
// background: the page doesn't wait, and a failure is the next request's
// to see.
export function warmFiles(access: Access, id: string, session: { token: string; login: string }): void {
  void (async () => {
    const ctx = await itemRef(access, id);
    const prNumber = ctx?.ref.kind === 'pr' ? ctx.ref.number : ctx?.ref.pr;
    if (ctx && prNumber !== undefined) await warmPrFiles(ctx.entry, prNumber, session);
  })().catch(() => undefined);
}

// The approval given in ronin to the item's PR (#658), while it's on that
// head: its page says it's approved, and by whom, as with GitHub's.
async function ownApprovalOn(ctx: { entry: RepoEntry; ref: ItemRef; gh?: RepoGithub }): Promise<OwnApproval | null> {
  const prNumber = ctx.ref.kind === 'pr' ? ctx.ref.number : ctx.ref.pr;
  const head = prNumber !== undefined ? ctx.gh?.prs.find((p) => p.number === prNumber)?.headRefOid : undefined;
  if (prNumber === undefined || !head) return null;
  try {
    const own = await withActiveRepo(ctx.entry, () => getOwnApprovals());
    return approvedHere(own, { number: prNumber, headRefOid: head }) ? own[prNumber]! : null;
  } catch (error) {
    log.error(`tablero: no se pudo leer la aprobación en ronin de ${ctx.entry.productRepo}#${prNumber}`, error);
    return null;
  }
}

// Whether the item's PR has auto-merge on: the model's (#970), not its label.
async function autoMergeOn(ctx: { entry: RepoEntry; ref: ItemRef }): Promise<boolean> {
  const prNumber = ctx.ref.kind === 'pr' ? ctx.ref.number : ctx.ref.pr;
  if (prNumber === undefined) return false;

  try {
    return await autoMergeOf(getDb(), ctx.entry.productRepo, prNumber);
  } catch (error) {
    log.error(`tablero: no se pudo leer el auto-merge de ${ctx.entry.productRepo}#${prNumber}`, error);
    return false;
  }
}

function approvedIn(pr: Discussion, own: OwnApproval): Discussion {
  if (pr.reviewDecision === 'CHANGES_REQUESTED') return pr;
  const decisions = (pr.decisions ?? []).filter((d) => d.author.toLowerCase() !== own.by.toLowerCase());
  return { ...pr, reviewDecision: 'APPROVED', decisions: [...decisions, { author: own.by, state: 'APPROVED' }] };
}

// How ronin's internal review stands on the head of the item's PR: failed
// (#491), the page says so and offers asking for it again; still to come
// on one of ronin's PRs, Archivos says its presentation waits for it.
async function internalReviewOn(ctx: { entry: RepoEntry; ref: ItemRef; gh?: RepoGithub }): Promise<'failed' | 'pending' | null> {
  const prNumber = ctx.ref.kind === 'pr' ? ctx.ref.number : ctx.ref.pr;
  const pr = prNumber !== undefined ? ctx.gh?.prs.find((p) => p.number === prNumber) : undefined;
  if (prNumber === undefined || !pr?.headRefOid) return null;

  try {
    const { reviewed, failed, seeded } = await withActiveRepo(ctx.entry, () => getInternalReviews());
    if (failed[prNumber] === pr.headRefOid) return 'failed';

    return seeded && reviewed[prNumber] !== pr.headRefOid && reviewedBranch(roninBranchOf(pr.headRefName, ctx.entry.productRepo)) ? 'pending' : null;
  } catch (error) {
    log.error(`tablero: no se pudo leer la review interna de ${ctx.entry.productRepo}#${prNumber}`, error);
    return null;
  }
}

// The branches of ronin's PRs that get an internal review: the code of an
// issue, not its spec, its spike or its plan. By ronin's name (#991).
const reviewedBranch = (branch: string) => branch.startsWith('ronin/') && !/\/(spec|spike|plan)$/.test(branch);
