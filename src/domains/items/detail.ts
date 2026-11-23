import { config } from '@platform/config/config.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import type { StuckWrites } from '@domains/model/stuck-writes.js';
import { getItemDiscussions, type Discussion } from '@platform/github/github.js';
import { issueQuestions, questionsIn, type PrQuestion } from '@platform/github/pr-body.js';
import { linearRefFrom, type LinearRef } from '@platform/linear/linear.js';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import { ReadCache } from '@platform/cache/read-cache.js';
import { resolveIntegration } from '@platform/integrations/registry/registry.js';
import { getDb } from '@platform/db/db.js';
import type { RepoGithub } from './github.js';
import type { PreviewData, PreviewUser } from '../previews/index.js';

// An item's page in the dashboard (#85): the issue's and the PR's bodies,
// each with its conversation (comments; a PR's reviews and review threads too), so the center has something to show whether or
// not an agent ran on it. An issue brings the slice PR that's moving; a
// slice PR, its tracking issue.
//
// Read only when an item is opened, never for the sidebar, and cached like
// the repo reads (items/github.ts): DASHBOARD_GITHUB_TTL_SECONDS, or
// sooner when one of the item's runs started or ended since, or a write or a
// webhook changed it (expireDetails).

export type ItemRef = GithubItemRef | WorkItemRef;

export interface GithubItemRef {
  kind: 'issue' | 'pr';
  number: number;
  // The other half: an issue's moving PR, a slice PR's issue.
  issue?: number;
  pr?: number;
}

// A work of a tracker other than GitHub Issues (#501, B5b): its dashboard id
// (`<workspace>/ENG-12`), its key, its issue in the tracker, and its moving PR.
export interface WorkItemRef {
  kind: 'work';
  id: string;
  key: string;
  tracker: ExternalRef;
  pr?: number;
  // One the model doesn't have yet (#699): an open issue of the workspace's
  // tracker, its page offering to delegate it, in one of `repos`.
  pending?: { workspace: string; repos: string[] };
}

// A work of another tracker as its page shows it (#501, B5b): read by the
// issues contract, the last comments only.
export interface WorkDoc {
  // The tracker's name, as people say it: 'Linear'.
  tracker: string;
  key: string;
  title: string;
  body: string;
  url: string;
  status: 'open' | 'closed';
  // The tracker's name for its state: 'In Progress'.
  stateName: string;
  comments: Array<{ author: string; body: string; createdAt: string; url: string }>;
}

export interface ItemDetail {
  fetchedAt: string;
  issue?: Discussion;
  // In place of `issue`, a work of a tracker other than GitHub Issues.
  work?: WorkDoc;
  pr?: Discussion;
  // The issue's Linear issue, from the Linear bot's comment on it (#101).
  linear?: LinearRef;
  // The questions ronin's internal review left in its PR's description
  // (#194), with their suggested answers: the page asks them.
  questions?: PrQuestion[];
  // The ones ronin left on the issue (#660), in its body (a spike) or in
  // the comment where it stopped to ask, with their suggested answers.
  issueQuestions?: PrQuestion[];
  // ronin's internal review didn't run on the PR's head (#491): the page
  // says so and offers asking for it again. Read apart (service.ts), not cached.
  internalReviewFailed?: boolean;
  // The preview of its PR (#518): who to log in as and what was prepared to
  // try it. Read apart (service.ts), with the item, to whoever can see it:
  // never in the snapshot everyone gets.
  preview?: PreviewDetail;
  // The writes about the issue or its PR that didn't go out (#501, §7):
  // the page says which and offers sending them again or discarding them.
  // Read apart (service.ts), from the model.
  stuckWrites?: StuckWrites[];
  error?: string;
}

export interface PreviewDetail {
  prNumber: number;
  users: PreviewUser[];
  data?: PreviewData;
  // What followed /preview: what was asked to be prepared.
  args?: string;
}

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

// What `number` is in this repo, from the cached repo read: an open issue
// brings its moving PR (a ronin issue's lowest open slice, otherwise, as
// anyone else's, its first open PR); an open PR, the issue it belongs to (#100). `runKind`: what
// its runs say it is, for one GitHub doesn't list (a closed issue, a merged PR).
export function resolveItem(number: number, gh: RepoGithub | undefined, runKind?: 'issue' | 'pr'): GithubItemRef | null {
  const own = gh?.issues.find((i) => i.number === number);
  if (own || gh?.openIssues.some((i) => i.number === number)) {
    const open = new Set(gh!.prs.map((pr) => pr.number));
    // A ronin issue's PR not yet in its slices (the pass that writes it
    // comes after the run; without webhooks, minutes later): the open PR
    // that closes it or is on its branch.
    const linked = gh!.prs.find((pr) => gh!.prIssue[pr.number] === number)?.number;
    const moving = own ? (own.slices.find((s) => !s.checked && s.prNumber !== null && open.has(s.prNumber))?.prNumber ?? linked) : linked;
    return { kind: 'issue', number, ...(moving ? { pr: moving } : {}) };
  }
  const pr = gh?.prs.find((p) => p.number === number);
  if (pr) {
    const tracking = gh!.prIssue[number] ?? Number(SLICE_BRANCH.exec(pr.headRefName)?.[1] ?? NaN);
    return { kind: 'pr', number, ...(Number.isInteger(tracking) ? { issue: tracking } : {}) };
  }
  // A merged (or closed) slice's PR, still its issue's.
  const sliced = gh?.issues.find((i) => i.slices.some((s) => s.prNumber === number));
  if (sliced) return { kind: 'pr', number, issue: sliced.number };
  // A closed issue, with the PR that closed it: its page keeps the PR's tabs.
  const closer = gh?.closedBy?.[number];
  if (closer !== undefined && runKind !== 'pr') return { kind: 'issue', number, pr: closer };
  return runKind ? { kind: runKind, number } : null;
}

const MAX_COMMENTS = 50;

// A work of another tracker: the work from its tracker, by the contract,
// and its moving PR from GitHub.
async function fetchWorkDetail(entry: RepoEntry, ref: WorkItemRef): Promise<ItemDetail> {
  const issues = await resolveIntegration(ref.tracker.connectionId, 'issues');
  const [tracker, work, comments, pr] = await Promise.all([
    trackerName(ref.tracker.connectionId),
    issues.get(ref.tracker),
    issues.comments(ref.tracker, { last: MAX_COMMENTS }),
    ref.pr !== undefined ? withActiveRepo(entry, async () => (await getItemDiscussions(undefined, ref.pr)).pr) : undefined,
  ]);
  const questions = pr ? questionsIn(pr.body) : [];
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
      comments: comments.map((c) => ({ author: c.author ?? '', body: c.body, createdAt: c.createdAt.toISOString(), url: c.ref.url ?? work.url })),
    },
    ...(pr ? { pr: { ...pr, comments: pr.comments.slice(-MAX_COMMENTS) } } : {}),
    ...(questions.length ? { questions } : {}),
    ...(asked.length ? { issueQuestions: asked } : {}),
  };
}

const TRACKER_NAMES: Record<string, string> = { github: 'GitHub', linear: 'Linear', jira: 'Jira', gitlab: 'GitLab' };

async function trackerName(connectionId: string): Promise<string> {
  const row = await getDb()?.selectFrom('connections').select('integration').where('id', '=', connectionId).executeTakeFirst();
  return row ? (TRACKER_NAMES[row.integration] ?? row.integration) : 'el tracker';
}

async function fetchDetail(entry: RepoEntry, ref: ItemRef): Promise<ItemDetail> {
  if (ref.kind === 'work') return fetchWorkDetail(entry, ref);
  return withActiveRepo(entry, async () => {
    const issueNumber = ref.kind === 'issue' ? ref.number : ref.issue;
    const prNumber = ref.kind === 'pr' ? ref.number : ref.pr;
    // Both in one query (#368).
    const { issue, pr } = await getItemDiscussions(issueNumber, prNumber);
    // Each half with its own conversation, shown on its own tab: the issue's
    // comments under the issue, the PR's comments and reviews under the PR.
    const trim = (d: Discussion): Discussion => ({ ...d, comments: d.comments.slice(-MAX_COMMENTS) });
    const linear = issue ? linearRefFrom(issue.comments) : null;
    const questions = pr ? questionsIn(pr.body) : [];
    const asked = issue ? issueQuestions(issue.body, issue.comments) : [];
    return {
      fetchedAt: new Date().toISOString(),
      ...(linear ? { linear } : {}),
      ...(issue ? { issue: trim(issue) } : {}),
      ...(pr ? { pr: trim(pr) } : {}),
      ...(questions.length ? { questions } : {}),
      ...(asked.length ? { issueQuestions: asked } : {}),
    };
  });
}

// Items nobody opened in a while are dropped, so the cache doesn't grow with every item ever opened.
const cache = new ReadCache<ItemDetail>({
  label: (key) => key,
  ttlMs: () => config.dashboard.githubTtlSeconds * 1000,
  forgetMs: 30 * 60_000,
  failed: (previous, error) => ({ ...(previous ?? { fetchedAt: '' }), error }),
});

// Tagged with the repo and each number it shows: an issue's page carries its PR too.
export function itemDetail(entry: RepoEntry, ref: ItemRef, changedSince = 0, now = Date.now()): Promise<ItemDetail> {
  const repo = entry.productRepo;
  const key = ref.kind === 'work' ? `${repo}#work:${ref.id}:${ref.pr ?? ''}` : `${repo}#${ref.kind}${ref.number}:${ref.issue ?? ''}:${ref.pr ?? ''}`;
  const numbers = (ref.kind === 'work' ? [ref.pr] : [ref.number, ref.issue, ref.pr]).filter((n): n is number => n !== undefined);
  const tags = [repo, ...numbers.map((n) => `${repo}#${n}`), ...(ref.kind === 'work' ? [ref.id] : [])];
  return cache.get(key, () => fetchDetail(entry, ref), { tags, changedSince, now });
}

// After a write to `number` (or, without it, to any of the repo's items):
// read again right away. `wait`: the next request waits for it — the person
// who wrote sees what they did; a webhook's doesn't.
export function expireDetails(repo: string, number?: number, { wait = false }: { wait?: boolean } = {}): void {
  cache.expire(number === undefined ? repo : `${repo}#${number}`, { wait });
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

export function resetDetailCache(): void {
  cache.clear();
}
