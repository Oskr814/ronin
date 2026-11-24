import { keptOf, openSessions } from '../live-edit/store.js';
import { specViews, type SpecView } from '../spec/store.js';
import { config } from '@platform/config/config.js';
import {
  listOpenIssues,
  listOpenPrsWithChecks,
  listPrClosingIssues,
  listRecentlyClosed,
  type GithubState,
  type RecentlyClosed,
  type OpenIssue,
  type OpenPr,
} from '@platform/github/github.js';
import { approvedHere, getBlocks, getOwnApprovals, type BlockRecord } from '@platform/state/local-state.js';
import { log } from '@platform/logger.js';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import { ReadCache } from '@platform/cache/read-cache.js';
import { getDb } from '@platform/db/db.js';
import { listPreviewStates } from '../previews/index.js';
import { modelWorks, type IssueView } from './works.js';

// What the dashboard reads from GitHub (#65), per repo: every open issue, for
// the search and to delegate one (#100); every open PR with its checks and the issues it closes; and
// how the latest closed ones closed (#129). Plus what this runner keeps about them: the
// reasons it blocked them (local state) and the previews it has up.
//
// Cached (platform/cache/read-cache.ts): several open tabs, each polling,
// never multiply GitHub's calls. A repo is read again after
// DASHBOARD_GITHUB_TTL_SECONDS, or sooner when one of its runs started or
// ended since the last read, or when a write from the dashboard or a webhook
// changed it (expireGithub). While a read is on its way, the previous one is
// served — the sidebar never waits for a whole read of the repo, only its
// very first one; if it fails, the previous one stays, with the error, so
// the page can say its GitHub data is old. The previews and ronin's works are
// the exception, read again on every call: the previews are files on this
// machine, so a preview whose data just got ready says so on the next poll;
// the works are the model's (#501, B5), a query to the database.

export type { IssueView };

export interface PreviewView {
  prNumber: number;
  appName: string;
  url: string;
  startedAt?: string;
  expiresAt?: string;
  // Still making the PR's test data (preview.ts).
  preparing?: boolean;
  // The commit it's on, and whether it's moving to a newer one.
  sha: string;
  updating?: boolean;
  // A live edit session on it (#752): its time doesn't run while it's open.
  live?: { id: string; owner: string; status: 'starting' | 'open' | 'finishing'; files: number };
  // What the last session that closed without finishing kept on a branch
  // apart, until its owner decides: why it closed, and when.
  kept?: { id: string; owner: string; branch: string; files: number; endedAt: string | null; reason: 'idle' | 'closed' | 'lost' | null; by: string | null };
}

export interface RepoGithub {
  repo: string;
  fetchedAt: string;
  // The specs being talked over (#772), read again on every call like the previews.
  specs?: SpecView[];
  // ronin's works of the repo, from the model (works.ts).
  issues: IssueView[];
  // Every open issue, ronin's included.
  openIssues: OpenIssue[];
  prs: OpenPr[];
  // The open issue each open PR belongs to, by PR number (linkPrs).
  prIssue: Record<number, number>;
  // How the latest closed issues and PRs closed, by number (#129).
  closed?: Record<number, GithubState>;
  // Their titles, and the PR that closed each issue: a closed issue's page
  // keeps its title, its PR and its files.
  closedTitles?: Record<number, string>;
  closedBy?: Record<number, number>;
  previews: PreviewView[];
  blocks: Record<string, BlockRecord>;
  error?: string;
}

const BRANCH_NUMBER = /(?:^|[/_-])(\d+)(?=$|[/_-])/;

// The issue a PR belongs to (#100): the slice of a ronin issue it is, else
// the open issue it closes, else the open issue whose number its branch
// carries ("feat/405-algo", "valeria/228/slice-12"). A PR with none of those
// belongs to no issue.
export function linkPrs(
  prs: Array<Pick<OpenPr, 'number' | 'headRefName'>>,
  closing: Record<number, number[]>,
  issues: Array<Pick<IssueView, 'number' | 'slices'>>,
  open: Set<number>,
): Record<number, number> {
  const links: Record<number, number> = {};
  for (const pr of prs) {
    const slice = issues.find((i) => i.slices.some((s) => s.prNumber === pr.number));
    const closes = (closing[pr.number] ?? []).find((n) => open.has(n));
    const branch = Number(BRANCH_NUMBER.exec(pr.headRefName)?.[1]);
    const issue = slice?.number ?? closes ?? (open.has(branch) ? branch : undefined);
    if (issue !== undefined) links[pr.number] = issue;
  }
  return links;
}

// How the latest closed issues and PRs closed, per repo, as last read.
const lastClosed = new Map<string, RecentlyClosed>();

// What's cached of a repo: GitHub's read, without the works and the PR links
// that depend on them.
export type GithubRead = Omit<RepoGithub, 'previews' | 'issues' | 'prIssue' | 'specs'> & {
  // The open issues each open PR closes, by PR number.
  closing: Record<number, number[]>;
};

async function fetchRepo(entry: RepoEntry): Promise<GithubRead> {
  return withActiveRepo(entry, async () => {
    const [openIssues, listed, closing, closed, blocks, own] = await Promise.all([
      listOpenIssues(),
      listOpenPrsWithChecks(),
      listPrClosingIssues(),
      // Only for the icons: without it the dashboard still works, with the
      // last one read (GitHub failing for a moment shouldn't forget how they closed).
      listRecentlyClosed().then(
        (read) => {
          lastClosed.set(entry.productRepo, read);
          return read;
        },
        (error) => {
          log.error(`tablero: no se pudieron leer los cerrados de ${entry.productRepo}`, error);
          return lastClosed.get(entry.productRepo) ?? { states: {}, titles: {}, closedBy: {} };
        },
      ),
      getBlocks(),
      getOwnApprovals(),
    ]);
    // Approved in ronin on its head (#658): the same as on GitHub, for the
    // sidebar, Hoy and the decision bar.
    const prs = listed.map((pr) => (pr.reviewDecision !== 'CHANGES_REQUESTED' && approvedHere(own, pr) ? { ...pr, reviewDecision: 'APPROVED' as const } : pr));
    return {
      repo: entry.productRepo,
      fetchedAt: new Date().toISOString(),
      openIssues,
      prs,
      closing,
      closed: closed.states,
      closedTitles: closed.titles,
      closedBy: closed.closedBy,
      blocks,
    };
  });
}

// The repo's works in the model: only this installation's, so in personal
// mode only what the dev delegated (#592). Without the database, none.
async function readWorks(repo: string): Promise<IssueView[]> {
  const db = getDb();
  if (!db) return [];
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
    const sessions = db && previews.length ? await openSessions(db, entry.productRepo).catch(() => []) : [];
    const kept = db && previews.length ? await keptOf(db, entry.productRepo).catch(() => []) : [];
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
        ...(p.updating ? { updating: true } : {}),
        ...(p.startedAt ? { startedAt: p.startedAt } : {}),
        ...(p.startedAt && ttl > 0 && !live ? { expiresAt: new Date(Date.parse(p.startedAt) + ttl * 60_000).toISOString() } : {}),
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

const cache = new ReadCache<GithubRead>({
  label: (repo) => `el repositorio ${repo}`,
  ttlMs: () => config.dashboard.githubTtlSeconds * 1000,
  failed: (previous, error) => ({
    ...(previous ?? { fetchedAt: '', openIssues: [], prs: [], closing: {}, closed: {}, blocks: {} }),
    repo: previous?.repo ?? '',
    error,
  }),
});

// `changedSince`: the latest start or end of one of the repo's runs (epoch
// ms) — a read older than that is stale whatever its age.
export async function repoGithub(entry: RepoEntry, changedSince = 0, now = Date.now()): Promise<RepoGithub | undefined> {
  const key = entry.productRepo;
  const [github, previews, issues, specs] = await Promise.all([
    cache.get(key, () => fetchRepo(entry), { tags: [key], changedSince, now }),
    readPreviews(entry),
    readWorks(key),
    readSpecs(key),
  ]);
  if (!github) return undefined;
  const { closing, ...read } = github;
  const open = new Set([...read.openIssues.map((i) => i.number), ...issues.flatMap((i) => (i.number !== undefined ? [i.number] : []))]);
  return { ...read, repo: key, issues, prIssue: linkPrs(read.prs, closing, issues, open), previews, specs };
}

async function readSpecs(repo: string): Promise<SpecView[]> {
  const db = getDb();
  if (!db) return [];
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

// After the repo's settings changed: its next read is from scratch.
export function forgetGithub(repo: string): void {
  cache.forget(repo);
}

export function resetGithubCache(): void {
  cache.clear();
  lastClosed.clear();
}
