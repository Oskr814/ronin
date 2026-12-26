import type { ExternalRef } from '@platform/integrations/contract/common.js';
import { issueQuestions, visibleMarkdown } from '@platform/integrations/contract/change-body.js';
import { linearRefFrom } from '@platform/linear/linear.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { ReadCache } from '@platform/cache/read-cache.js';
import { resolveIntegration } from '@platform/integrations/registry/registry.js';
import { getDb } from '@platform/db/db.js';
import { WORKING_EVERY_MS } from '@apps/api/jobs/watch/cadence.js';
import { WORKING_MS } from '@apps/api/jobs/watch/store.js';
import { sameLogin } from '@platform/integrations/contract/login.js';
import { publishQuietly } from '@platform/events/bus.js';
import { loadItemDoc, saveItemDoc } from './doc-store.js';
import { detailDiff, reconcileMs, sayMissed } from './reconcile.js';
import type { Discussion, RepoGithub, ItemRef, GithubItemRef, WorkItemRef, ItemDetail, IssueView, SliceIssue, WorkSlice } from './types.js';
import { readPrDoc } from './pr-doc.js';
import { assigneeOf } from './tracker-changes.js';
import { readIssueDoc } from './issue-doc.js';
import { roninBranchOf } from '@platform/git/ronin-branch.js';

// An item's page in the dashboard (#85): the issue's and the PR's bodies,
// each with its conversation (comments; a PR's reviews and review threads too), so the center has something to show whether or
// not an agent ran on it. An issue brings the slice PR that's moving; a
// slice PR, its tracking issue. The PR is read by the code contract
// (pr-doc.ts, #970), the issue by the issues contract (issue-doc.ts). Both
// halves at once.
//
// Read only when an item is opened, never for the sidebar, and cached like
// the repo reads (items/github.ts): config.dashboard.githubTtlSeconds, or
// sooner when one of the item's runs started or ended since, or a write or a
// webhook changed it (expireDetails).

// The GitHub numbers an item's page shows: an issue or PR and its other
// half; a work of another tracker, only its PR.
export function refNumbers(ref: ItemRef): number[] {
  return (ref.kind === 'work' ? [ref.pr] : [ref.number, ref.issue, ref.pr]).filter((n): n is number => n !== undefined);
}

// What a person decides about when they retry or discard the writes that
// didn't go out (#501, §7): its issues and PRs on GitHub, and its work in
// another tracker.
export function stuckScope(ref: ItemRef, extra: number[] = []): { numbers: number[]; works?: ExternalRef[] } {
  const numbers = [...new Set([...extra, ...refNumbers(ref)])];
  return ref.kind === 'work' ? { numbers, works: [ref.tracker] } : { numbers };
}

// Its GitHub issue: none for a work of another tracker.
export function refIssue(ref: ItemRef): number | undefined {
  return ref.kind === 'issue' ? ref.number : ref.kind === 'pr' ? ref.issue : undefined;
}

const SLICE_BRANCH = /^ronin\/(\d+)\//;

// The PR whose preview is the item's (#518), if one is up: a PR's own; an
// issue's, on its moving PR, one of its slices or a PR that closes it —
// the one the snapshot shows on its row (list.ts).
export function previewPrOf(ref: ItemRef, gh: RepoGithub | undefined): number | undefined {
  if (!gh) return undefined;
  const prs =
    ref.kind === 'pr'
      ? [ref.number]
      : ref.kind === 'work'
        ? [
            ...(ref.pr !== undefined ? [ref.pr] : []),
            ...(gh.issues.find((i) => i.id === ref.id)?.slices.flatMap((s) => (s.prNumber !== null ? [s.prNumber] : [])) ?? []),
          ]
        : [
            ...(ref.pr !== undefined ? [ref.pr] : []),
            ...(gh.issues.find((i) => i.number === ref.number)?.slices.flatMap((s) => (s.prNumber !== null ? [s.prNumber] : [])) ?? []),
            ...Object.entries(gh.prIssue).flatMap(([pr, issue]) => (issue === ref.number ? [Number(pr)] : [])),
          ];
  return gh.previews.find((p) => prs.includes(p.prNumber))?.prNumber;
}

// The PR a work's page opens on: its lowest open slice's, or its spec's
// while open (#772). Before any slice has a PR, its spec's even merged, so
// the page doesn't fall back to the spec's draft while it plans.
export function movingPr(work: Pick<IssueView, 'slices' | 'prs'>, open: Set<number>): number | undefined {
  const slices = work.slices.flatMap((s) => (s.prNumber !== null ? [s.prNumber] : []));
  const own = work.prs ?? [];

  return [...slices, ...own].find((n) => open.has(n)) ?? (slices.length ? undefined : own[0]);
}

// What `number` is in this repo, from the cached repo read: an open issue
// brings its moving PR (a ronin issue's lowest open slice, otherwise, as
// anyone else's, its first open PR); an open PR, the issue it belongs to (#100). `runKind`: what
// its runs say it is, for one GitHub doesn't list (a closed issue, a merged PR).
export function resolveItem(number: number, gh: RepoGithub | undefined, runKind?: 'issue' | 'pr'): GithubItemRef | null {
  // A slice's sub-issue (#1002): with the slice's PR, open or merged.
  const child = sliceOfIssue(gh, `${gh?.repo}#${number}`);
  if (child) return { kind: 'issue', number, ...(child.slice.prNumber !== null ? { pr: child.slice.prNumber } : {}) };
  const own = gh?.issues.find((i) => i.number === number);
  if (own || gh?.openIssues.some((i) => i.number === number)) {
    const open = new Set(gh!.prs.map((pr) => pr.number));
    // A ronin issue's PR not yet in its slices (the pass that writes it
    // comes after the run; without webhooks, minutes later): the open PR
    // that closes it or is on its branch.
    const linked = gh!.prs.find((pr) => gh!.prIssue[pr.number] === number)?.number;
    const moving = own
      ? (own.slices.find((s) => !s.checked && s.prNumber !== null && open.has(s.prNumber))?.prNumber ?? linked ?? movingPr(own, open))
      : linked;
    return { kind: 'issue', number, ...(moving ? { pr: moving } : {}) };
  }
  const pr = gh?.prs.find((p) => p.number === number);
  if (pr) {
    const tracking = sliceIssueNumber(gh, number) ?? gh!.prIssue[number] ?? Number(SLICE_BRANCH.exec(roninBranchOf(pr.headRefName))?.[1] ?? NaN);
    return { kind: 'pr', number, ...(Number.isInteger(tracking) ? { issue: tracking } : {}) };
  }
  // A merged (or closed) slice's PR, still its issue's.
  const sliced = gh?.issues.find((i) => i.slices.some((s) => s.prNumber === number));
  if (sliced) return { kind: 'pr', number, issue: sliceIssueNumber(gh, number) ?? sliced.number };
  // A closed issue, with the PR that closed it: its page keeps the PR's tabs.
  const closer = gh?.closedBy?.[number];
  if (closer !== undefined && runKind !== 'pr') return { kind: 'issue', number, pr: closer };
  return runKind ? { kind: runKind, number } : null;
}

// The work and slice whose issue in the tracker is `id` (#1002).
export function sliceOfIssue(gh: RepoGithub | undefined, id: string): { work: IssueView; slice: WorkSlice & { issue: SliceIssue } } | null {
  for (const work of gh?.issues ?? []) {
    const slice = work.slices.find((s) => s.issue?.id === id);
    if (slice?.issue) return { work, slice: slice as WorkSlice & { issue: SliceIssue } };
  }

  return null;
}

// A slice PR's sub-issue on GitHub, its page's issue half: the slice's, not its work's.
function sliceIssueNumber(gh: RepoGithub | undefined, pr: number): number | undefined {
  const issue = gh?.issues.flatMap((i) => i.slices).find((s) => s.prNumber === pr)?.issue;
  const match = issue && /^(.+)#(\d+)$/.exec(issue.key);

  return match && match[1].toLowerCase() === gh!.repo.toLowerCase() ? Number(match[2]) : undefined;
}

const MAX_COMMENTS = 50;

// What the page shows of a conversation: the comments GitHub shows, not the
// ones that are only a marker (a bot's, ronin's link to Linear). Read after
// what the server takes from those markers (linearRefFrom, the questions).
function shown<C extends { body: string }>(comments: C[]): C[] {
  return comments.filter((c) => visibleMarkdown(c.body)).slice(-MAX_COMMENTS);
}

// A work of another tracker: the work from its tracker, by the contract,
// and its moving PR from GitHub.
async function fetchWorkDetail(entry: RepoEntry, ref: WorkItemRef): Promise<ItemDetail> {
  const issues = await resolveIntegration(ref.tracker.connectionId, 'issues');
  const [tracker, work, comments, pr] = await Promise.all([
    trackerName(ref.tracker.connectionId),
    issues.get(ref.tracker),
    issues.comments(ref.tracker, { last: MAX_COMMENTS }),
    ref.pr !== undefined ? readPrDoc(entry, ref.pr) : undefined,
  ]);
  const asked = issueQuestions(work.body, comments);
  return {
    fetchedAt: new Date().toISOString(),
    work: {
      tracker,
      key: work.key,
      title: work.title,
      body: work.body,
      url: work.url,
      status: work.status,
      stateName: work.stateName,
      assignee: assigneeOf(work),
      comments: shown(comments.map((c) => ({ author: c.author ?? '', body: c.body, createdAt: c.createdAt.toISOString(), url: c.ref.url ?? work.url }))),
    },
    ...(pr ? { pr: { ...pr, comments: shown(pr.comments) } } : {}),
    ...(asked.length ? { issueQuestions: asked } : {}),
  };
}

const TRACKER_NAMES: Record<string, string> = { github: 'GitHub', linear: 'Linear', jira: 'Jira', gitlab: 'GitLab' };

// Only its name on the page: one that can't be read is «el tracker».
async function trackerName(connectionId: string): Promise<string> {
  const row = await getDb()
    .selectFrom('connections')
    .select('integration')
    .where('id', '=', connectionId)
    .executeTakeFirst()
    .catch(() => undefined);
  return row ? (TRACKER_NAMES[row.integration] ?? row.integration) : 'el tracker';
}

// An issue of the repo by its number, by the issues contract (#970,
// issue-doc.ts); none where the repo has no issues by number.
async function readIssue(entry: RepoEntry, number: number): Promise<Discussion | undefined> {
  return (await readIssueDoc(entry.productRepo, number)) ?? undefined;
}

async function fetchDetail(entry: RepoEntry, ref: ItemRef): Promise<ItemDetail> {
  if (ref.kind === 'work') return fetchWorkDetail(entry, ref);
  const issueNumber = ref.kind === 'issue' ? ref.number : ref.issue;
  const prNumber = ref.kind === 'pr' ? ref.number : ref.pr;
  const [issue, pr] = await Promise.all([
    issueNumber !== undefined ? readIssue(entry, issueNumber) : undefined,
    prNumber !== undefined ? readPrDoc(entry, prNumber) : undefined,
  ]);

  // Each half with its own conversation, shown on its own tab: the issue's
  // comments under the issue, the PR's comments and reviews under the PR.
  const trim = (d: Discussion): Discussion => ({ ...d, comments: shown(d.comments) });
  const linear = issue ? linearRefFrom(issue.comments) : null;
  const asked = issue ? issueQuestions(issue.body, issue.comments) : [];

  return {
    fetchedAt: new Date().toISOString(),
    ...(linear ? { linear } : {}),
    ...(issue ? { issue: trim(issue) } : {}),
    ...(pr ? { pr: trim(pr) } : {}),
    ...(asked.length ? { issueQuestions: asked } : {}),
  };
}

// Items nobody opened in a while are dropped, so the cache doesn't grow with
// every item ever opened. One someone was working with stays, and what changes
// in it is read again now and then though nobody has it open.
const cache = new ReadCache<ItemDetail>({
  // Kept in the base (#1293): one opened before opens at once.
  store: {
    load: (key) => loadItemDoc(getDb(), key),
    save: (key, doc) => saveItemDoc(getDb(), key, doc),
    // The page that got the old one asks for this one, without waiting for its next read.
    caughtUp: (key) => publishQuietly(getDb(), { type: 'page', repo: key.slice(0, key.indexOf('#')) }),
  },
  label: (key) => key,
  ttlMs: reconcileMs,
  reconciled: (key, before, after) => sayMissed(key, before.error || key.includes('#work:') ? [] : detailDiff(before, after)),
  forgetMs: WORKING_MS,
  // An integration that's slow doesn't keep a page from showing what there is.
  behindMs: 2_000,
  background: { forMs: WORKING_MS, everyMs: WORKING_EVERY_MS },
  failed: (previous, error) => ({ ...(previous ?? { fetchedAt: '' }), error }),
});

// Its key, and its tags: the repo and each number it shows, since an issue's page carries its PR too.
function cached(entry: RepoEntry, ref: ItemRef): { key: string; tags: string[] } {
  const repo = entry.productRepo;
  const key = ref.kind === 'work' ? `${repo}#work:${ref.id}:${ref.pr ?? ''}` : `${repo}#${ref.kind}${ref.number}:${ref.issue ?? ''}:${ref.pr ?? ''}`;
  const numbers = (ref.kind === 'work' ? [ref.pr] : [ref.number, ref.issue, ref.pr]).filter((n): n is number => n !== undefined);

  return { key, tags: [repo, ...numbers.map((n) => `${repo}#${n}`), ...(ref.kind === 'work' ? [ref.id] : [])] };
}

export function itemDetail(entry: RepoEntry, ref: ItemRef, changedSince = 0, now = Date.now()): Promise<ItemDetail> {
  const { key, tags } = cached(entry, ref);
  // A comment in Linear or JIRA doesn't always move its issue's date: while
  // the page is open, the periodic queries ask for its last comment (watch/trackers.ts).

  return cache.get(key, () => fetchDetail(entry, ref), { tags, changedSince, now });
}

// Someone looks at it: read again if its last read is older than `maxAgeMs` (ReadCache.fresh).
export function freshDetail(entry: RepoEntry, ref: ItemRef, maxAgeMs: number, changedSince = 0): Promise<boolean> {
  const { key, tags } = cached(entry, ref);

  return cache.fresh(key, () => fetchDetail(entry, ref), { tags, changedSince, maxAgeMs });
}

// After a write to `number` (or, without it, to any of the repo's items):
// read again right away. `wait`: the next request waits for it — the person
// who wrote sees what they did; a webhook's doesn't.
export function expireDetails(repo: string, number?: number, { wait = false }: { wait?: boolean } = {}): void {
  cache.expire(number === undefined ? repo : `${repo}#${number}`, { wait });
}

// The page of another tracker's issue, by its id in the dashboard (`<workspace>/ENG-12`).
export function expireWorkDetails(id: string): void {
  cache.expire(id, { wait: true });
}

// A write shown before it's done (optimistic.ts), on the pages that show
// `number`: returns how to take it back.
export function patchDetails(repo: string, number: number, change: (detail: ItemDetail) => ItemDetail): () => void {
  return cache.patch(`${repo}#${number}`, change);
}

// The pull request with someone's review: where they stand now, and the
// verdict, unless someone else asks for changes.
export function addReviewDecision(pr: Discussion, author: string, state: 'APPROVED' | 'CHANGES_REQUESTED'): Discussion {
  const others = (pr.decisions ?? []).filter((d) => !sameLogin(d.author, author));
  const reviewDecision = others.some((d) => d.state === 'CHANGES_REQUESTED') ? 'CHANGES_REQUESTED' : state;

  return { ...pr, reviewDecision, decisions: [...others, { author, state }] };
}

// A comment just posted from the dashboard, on the pages that show `number`:
// there before the read that follows lands.
export function addDetailComment(repo: string, number: number, comment: Discussion['comments'][number]): void {
  cache.update(`${repo}#${number}`, (d) => ({
    ...d,
    ...(d.issue?.number === number ? { issue: { ...d.issue, comments: [...d.issue.comments, comment].slice(-MAX_COMMENTS) } } : {}),
    ...(d.pr?.number === number ? { pr: { ...d.pr, comments: [...d.pr.comments, comment].slice(-MAX_COMMENTS) } } : {}),
  }));
}

export const distrustDetails = (): void => cache.distrust();

export function resetDetailCache(): void {
  cache.clear();
}
