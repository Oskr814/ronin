import { keptOf, openSessions } from '@domains/previews/live-edit/store.js';
import { specViews } from '@domains/spec/store.js';
import type { SpecView } from '@domains/spec/types.js';
import { config } from '@platform/config/config.js';
import type { Check, ExternalChange, ReviewDecision } from '@platform/integrations/contract/code.js';
import { codeOf } from '@platform/integrations/registry/code-of.js';
import { roninBranchOf } from '@platform/git/ronin-branch.js';
import { workNumber } from './issue-doc.js';
import { trackerNumbered } from '@platform/integrations/registry/numbered-issues.js';
import { approvedHere, getBlocks, getOwnApprovals, type OwnApproval } from '@platform/state/local-state.js';
import { log } from '@platform/logger.js';
import { webUrl } from '@ui/web-url.js';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import { ReadCache } from '@platform/cache/read-cache.js';
import { getDb } from '@platform/db/db.js';
import { listPreviewStates } from '@domains/previews/preview.js';
import { reconcileMs, repoDiff, sayMissed } from './reconcile.js';
import { loadRepoRead, saveRepoRead } from './repo-store.js';
import { modelWorks } from './works.js';
import type { GithubState, IssueView, OpenIssue, OpenPr, RepoGithub, PreviewView } from './types.js';

// What the dashboard reads from GitHub (#65), per repo: every open issue, for
// the search and to delegate one (#100); every open PR with its checks and
// the issues it closes, by the code contract (#970); and
// how the latest closed ones closed (#129). Plus what this runner keeps about them: the
// reasons it blocked them (local state) and the previews it has up.
//
// Cached (platform/cache/read-cache.ts): several open tabs, each polling,
// never multiply GitHub's calls. A repo is read again every now and then
// (reconcile.ts), or sooner when the periodic queries saw it change, one of its runs started or
// ended since the last read, or when a write from the dashboard or a webhook
// changed it (expireGithub). While a read is on its way, the previous one is
// served — the sidebar never waits for a whole read of the repo, only its
// very first one, and not after a restart: the last read is kept in the
// base (repo-store.ts, #1293); if it fails, the previous one stays, with the error, so
// the page can say its GitHub data is old. The previews and ronin's works are
// the exception, read again on every call: the previews are files on this
// machine, so a preview whose data just got ready says so on the next poll;
// the works are the model's (#501, B5), a query to the database.

export type { IssueView };

// An issue's number in a branch starts one of its segments ("feat/405-algo",
// "valeria/228/slice-12"); the number after a word and a dash is a key's
// (ronin/san-30/slice-1 → SAN-30, a work of Linear or Jira), not an issue
// of this repository (#1000).
const BRANCH_NUMBER = /(?:^|\/)(\d+)(?=$|[/_-])/;

// The issue a PR belongs to (#100): the slice of a ronin issue it is, else
// the open issue it closes, else the open issue whose number its branch
// carries ("feat/405-algo", "valeria/228/slice-12"). A PR with none of those
// belongs to no issue, nor does one of a work of another tracker (#1000):
// that one goes with its work. A branch the repository's rules renamed
// (#991) is read by ronin's name for it.
export function linkPrs(
  prs: Array<Pick<OpenPr, 'number' | 'headRefName'>>,
  closing: Record<number, number[]>,
  issues: Array<Pick<IssueView, 'number' | 'slices' | 'prs'>>,
  open: Set<number>,
  repo?: string,
): Record<number, number> {
  const links: Record<number, number> = {};
  for (const pr of prs) {
    const work = issues.find((i) => i.slices.some((s) => s.prNumber === pr.number) || i.prs?.includes(pr.number));
    if (work && work.number === undefined) continue;

    const closes = (closing[pr.number] ?? []).find((n) => open.has(n));
    const branch = Number(BRANCH_NUMBER.exec(roninBranchOf(pr.headRefName, repo))?.[1]);
    const issue = work?.number ?? closes ?? (open.has(branch) ? branch : undefined);
    if (issue !== undefined) links[pr.number] = issue;
  }

  return links;
}

// Every open PR may be listed: what gh's list read at most.
const OPEN_PRS_LIMIT = 300;

const OUTCOMES: Record<Check['state'], OpenPr['checks'][number]['outcome']> = { success: 'passed', skipped: 'passed', failure: 'failed', pending: 'pending' };

const DECISIONS: Record<ReviewDecision, OpenPr['reviewDecision']> = {
  approved: 'APPROVED',
  changes_requested: 'CHANGES_REQUESTED',
  review_required: 'REVIEW_REQUIRED',
};

// An open PR as the dashboard lists it, from the code contract (#970).
function openPrOf(change: ExternalChange): OpenPr {
  return {
    number: change.number,
    title: change.title,
    url: change.url,
    author: change.author?.login ?? '',
    isDraft: change.draft,
    headRefName: change.branch,
    baseRefName: change.base,
    reviewDecision: change.reviewDecision ? DECISIONS[change.reviewDecision] : '',
    checks: change.checks.map((c) => ({ name: c.name, outcome: OUTCOMES[c.state], ...(webUrl(c.url) ? { url: c.url } : {}) })),
    mergeable: change.mergeable === null ? 'UNKNOWN' : change.mergeable ? 'MERGEABLE' : 'CONFLICTING',
    ...(change.headSha ? { headRefOid: change.headSha } : {}),
    ...(change.fromFork ? { fork: true as const } : {}),
  };
}

// The number of an issue or a change of this same repo, by its key (owner/repo#3).
function numberIn(repo: string, key: string): number | null {
  const at = key.lastIndexOf('#');
  const n = /^\d+$/.exec(key.slice(at + 1))?.[0];

  return at > 0 && n !== undefined && key.slice(0, at).toLowerCase() === repo.toLowerCase() ? Number(n) : null;
}

// Approved in ronin on its head (#658): the same as on GitHub, for the
// sidebar, Hoy and the decision bar.
const withOwnApproval = (own: Record<number, OwnApproval>, pr: OpenPr): OpenPr =>
  pr.reviewDecision !== 'CHANGES_REQUESTED' && approvedHere(own, pr) ? { ...pr, reviewDecision: 'APPROVED' } : pr;

// Every open PR with its checks, and the issues of the repo each one closes.
async function openPrs(repo: string): Promise<{ prs: OpenPr[]; closing: Record<number, number[]> }> {
  const code = await codeOf(repo);
  const listed = await code.code.listChanges(code.project, { state: 'open', first: OPEN_PRS_LIMIT });
  const prs: OpenPr[] = [];
  const closing: Record<number, number[]> = {};
  for (const change of listed) {
    prs.push(openPrOf(change));
    closing[change.number] = change.closes.flatMap((key) => numberIn(repo, key) ?? []);
  }

  return { prs, closing };
}

// The last issues and PRs closed (by latest update), each with how it
// closed: what the dashboard lists that isn't open anymore is what ronin
// worked on lately. With their titles, and the PR that closed each issue
// (closedWorks' closedBy), so a closed issue's page keeps its title and its
// PR. The issues people call by a number (numbered-issues.ts: the
// tracker's, or the GitHub issues of the code in a workspace on Linear).
export interface RecentlyClosed {
  states: Record<number, GithubState>;
  titles: Record<number, string>;
  closedBy: Record<number, number>;
}

const RECENTLY_CLOSED = 100;

// Every open issue people call by a number, as gh's list read at most.
const OPEN_ISSUES_LIMIT = 500;

// The repo's open issues by number, by the issues contract (#970): its
// tracker's, where it numbers them (GitHub Issues). None with Linear or
// JIRA: the dashboard doesn't read the GitHub issues of a workspace whose
// tracker is another (#1294); the tracker's come by its queue and search.
async function readOpenIssues(repo: string): Promise<OpenIssue[]> {
  const numbered = await trackerNumbered(repo);
  if (!numbered) return [];

  const works = await numbered.issues.openWorks({ first: OPEN_ISSUES_LIMIT, project: numbered.project });

  return works.flatMap((work) => {
    const number = workNumber(numbered, work);
    return number === null ? [] : [{ number, title: work.title, url: work.url }];
  });
}

async function recentlyClosed(repo: string): Promise<RecentlyClosed> {
  const [code, numbered] = await Promise.all([codeOf(repo), trackerNumbered(repo)]);
  const [closed, merged, works] = await Promise.all([
    code.code.listChanges(code.project, { state: 'closed', first: RECENTLY_CLOSED }),
    code.code.listChanges(code.project, { state: 'merged', first: RECENTLY_CLOSED }),
    numbered?.issues.closedWorks?.({ first: RECENTLY_CLOSED, project: numbered.project }) ?? [],
  ]);
  const changes = [...closed, ...merged].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()).slice(0, RECENTLY_CLOSED);
  const issues = works.flatMap((w) => {
    const number = workNumber(numbered!, w);
    return number === null ? [] : [{ number, work: w }];
  });

  return {
    states: Object.fromEntries([
      ...issues.map(({ number, work }) => [number, work.closedReason === 'not_planned' ? 'not_planned' : 'completed'] as const),
      ...changes.map((c) => [c.number, c.state === 'merged' ? 'merged' : 'closed'] as const),
    ]),
    titles: Object.fromEntries([...issues.map(({ number, work }) => [number, work.title] as const), ...changes.map((c) => [c.number, c.title] as const)]),
    closedBy: Object.fromEntries(
      issues.flatMap(({ number, work }) => {
        const pr = work.closedBy === null ? null : numberIn(repo, work.closedBy);
        return pr === null ? [] : [[number, pr]];
      }),
    ),
  };
}

// How the latest closed issues and PRs closed, per repo, as last read.
const lastClosed = new Map<string, RecentlyClosed>();

// What's cached of a repo: GitHub's read, without the works and the PR links
// that depend on them.
export type GithubRead = Omit<RepoGithub, 'previews' | 'issues' | 'prIssue' | 'specs' | 'blocks'> & {
  // The open issues each open PR closes, by PR number.
  closing: Record<number, number[]>;
};

async function fetchRepo(entry: RepoEntry): Promise<GithubRead> {
  return withActiveRepo(entry, async () => {
    const [openIssues, { prs: listed, closing }, closed, own] = await Promise.all([
      readOpenIssues(entry.productRepo),
      openPrs(entry.productRepo),
      // Only for the icons: without it the dashboard still works, with the
      // last one read (GitHub failing for a moment shouldn't forget how they closed).
      recentlyClosed(entry.productRepo).then(
        (read) => {
          lastClosed.set(entry.productRepo, read);
          return read;
        },
        (error) => {
          log.error(`tablero: no se pudieron leer los cerrados de ${entry.productRepo}`, error);
          return lastClosed.get(entry.productRepo) ?? { states: {}, titles: {}, closedBy: {} };
        },
      ),
      getOwnApprovals(),
    ]);
    const prs = listed.map((pr) => withOwnApproval(own, pr));
    return {
      repo: entry.productRepo,
      fetchedAt: new Date().toISOString(),
      openIssues,
      prs,
      closing,
      closed: closed.states,
      closedTitles: closed.titles,
      closedBy: closed.closedBy,
    };
  });
}

// The repo's works in the model: only this installation's, so in personal
// mode only what the dev delegated (#592).
async function readWorks(repo: string): Promise<IssueView[]> {
  const db = getDb();
  try {
    return await modelWorks(db, repo);
  } catch (error) {
    log.error(`tablero: no se pudieron leer los trabajos de ${repo}`, error);
    return [];
  }
}

async function readPreviews(entry: RepoEntry): Promise<PreviewView[]> {
  const ttl = config.previewTtlMinutes;
  try {
    const previews = await withActiveRepo(entry, () => listPreviewStates());
    const db = getDb();
    const sessions = previews.length ? await openSessions(db, entry.productRepo).catch(() => []) : [];
    const kept = previews.length ? await keptOf(db, entry.productRepo).catch(() => []) : [];
    return previews.map((p) => {
      const session = sessions.find((x) => x.prNumber === p.prNumber && x.status !== 'closed');
      const live = session ? { id: session.id, owner: session.owner, status: session.status as 'open', files: session.files.length } : undefined;
      const left = kept.find((x) => x.prNumber === p.prNumber);
      const keptView = left?.leftover
        ? {
            id: left.id,
            owner: left.owner,
            branch: left.leftover.branch,
            files: left.files.length,
            endedAt: left.endedAt,
            reason: left.closeReason,
            by: left.closedBy,
          }
        : undefined;
      return {
        prNumber: p.prNumber,
        appName: p.appName,
        url: p.url,
        sha: p.sha,
        ...(p.status === 'up' && p.held ? { held: p.held } : {}),
        ...(p.startedAt ? { startedAt: p.startedAt } : {}),
        ...(p.status === 'paused' ? { paused: { at: p.pausedAt ?? p.startedAt ?? '', by: p.pausedBy ?? 'ttl' } } : {}),
        ...(p.status === 'up' && p.startedAt && ttl > 0 ? { expiresAt: new Date(Date.parse(p.startedAt) + ttl * 60_000).toISOString() } : {}),
        ...(p.preparing ? { preparing: true } : {}),
        ...(live ? { live } : {}),
        ...(keptView ? { kept: keptView } : {}),
      };
    });
  } catch (error) {
    log.error(`tablero: no se pudieron leer las previews de ${entry.productRepo}`, error);
    return [];
  }
}

const nothingRead = (repo: string): GithubRead => ({ repo, fetchedAt: '', openIssues: [], prs: [], closing: {}, closed: {} });

const cache = new ReadCache<GithubRead>({
  // Kept in the base (#1293): listed right after a restart, before GitHub answers.
  store: {
    load: (repo) => loadRepoRead(getDb(), repo),
    save: (repo, { error: _error, ...read }) => saveRepoRead(getDb(), { ...read, repo }),
  },
  label: (repo) => `el repositorio ${repo}`,
  ttlMs: reconcileMs,
  reconciled: (repo, before, after) => sayMissed(repo, before.error ? [] : repoDiff(before, after)),
  failed: (previous, error) => ({
    ...(previous ?? nothingRead('')),
    error,
  }),
});

// `changedSince`: the latest start or end of one of the repo's runs (epoch
// ms) — a read older than that is stale whatever its age.
// `firstWaitMs`: how long to wait for a read when the base has none of the
// repo yet (one just added, or the first start with repo-store.ts), which in
// one with thousands of pull requests took 25 s. Past it, what ronin has of
// the repo comes without GitHub's part (`reading`). Without it, that read
// is waited for whole.
export async function repoGithub(
  entry: RepoEntry,
  changedSince = 0,
  now = Date.now(),
  { firstWaitMs }: { firstWaitMs?: number } = {},
): Promise<RepoGithub | undefined> {
  const key = entry.productRepo;
  const [github, blocks, previews, issues, specs] = await Promise.all([
    cache.get(key, () => fetchRepo(entry), {
      tags: [key],
      changedSince,
      now,
      ...(firstWaitMs !== undefined ? { first: { waitMs: firstWaitMs, meanwhile: () => ({ ...nothingRead(key), reading: true as const }) } } : {}),
    }),
    withActiveRepo(entry, () => getBlocks()),
    readPreviews(entry),
    readWorks(key),
    readSpecs(key),
  ]);
  if (!github) return undefined;
  const { closing, ...read } = github;
  const open = new Set([...read.openIssues.map((i) => i.number), ...issues.flatMap((i) => (i.number !== undefined ? [i.number] : []))]);
  return { ...read, repo: key, blocks, issues, prIssue: linkPrs(read.prs, closing, issues, open, key), previews, specs };
}

async function readSpecs(repo: string): Promise<SpecView[]> {
  const db = getDb();
  try {
    return await specViews(db, repo);
  } catch (error) {
    log.error(`tablero: no se pudieron leer los specs en curso de ${repo}`, error);
    return [];
  }
}

// After something changed the repo from the dashboard or GitHub said so (a
// webhook): read again right away, the previous read served meanwhile.
// `wait`: the next request waits for that read, for something the person
// is about to open (an issue they just created).
export function expireGithub(repo: string, { wait = false }: { wait?: boolean } = {}): void {
  cache.expire(repo, { wait });
}

// What a write already knows about the repo, in what's kept (a new issue in
// the list), so it shows before the read that follows lands.
export function updateGithub(repo: string, change: (github: GithubRead) => GithubRead): void {
  cache.update(repo, change);
}

// The same before the write is done (optimistic.ts): returns how to take it back.
export function patchGithub(repo: string, change: (github: GithubRead) => GithubRead): () => void {
  return cache.patch(repo, change);
}

// Pull requests known to be merged (#1171): so in what's kept, before the
// read that follows lands. Out of the open ones, whichever read they're in.
export function mergedOnGithub(repo: string, numbers: number[]): void {
  updateGithub(repo, (github) => ({
    ...github,
    prs: github.prs.filter((pr) => !numbers.includes(pr.number)),
    closed: { ...github.closed, ...Object.fromEntries(numbers.map((n) => [n, 'merged' as const])) },
  }));
}

// A pull request just read for its page: its checks, its state and its
// conflicts go to the list too, without reading the repository whole. One
// the list doesn't have open stays out: this read may be older than its merge.
export async function noteChange(entry: RepoEntry, change: ExternalChange): Promise<void> {
  const repo = entry.productRepo;
  if (!cache.has(repo)) return;

  if (change.state !== 'open') {
    patchGithub(repo, (github) =>
      github.prs.some((pr) => pr.number === change.number)
        ? {
            ...github,
            prs: github.prs.filter((pr) => pr.number !== change.number),
            closed: { ...github.closed, [change.number]: change.state === 'merged' ? 'merged' : 'closed' },
          }
        : github,
    );
    return;
  }

  const own = await withActiveRepo(entry, () => getOwnApprovals());
  const read = withOwnApproval(own, openPrOf(change));
  patchGithub(repo, (github) => {
    const listed = github.prs.find((pr) => pr.number === change.number);
    if (!listed || JSON.stringify(listed) === JSON.stringify(read)) return github;

    return { ...github, prs: github.prs.map((pr) => (pr === listed ? read : pr)) };
  });
}

export const distrustGithub = (): void => cache.distrust();

// After the repo's settings changed: its next read is from scratch.
export function forgetGithub(repo: string): void {
  cache.forget(repo);
}

export function resetGithubCache(): void {
  cache.clear();
  lastClosed.clear();
}
