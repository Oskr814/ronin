import { config } from '@platform/config/config.js';
import { isIntegrationError } from '@platform/integrations/contract/errors.js';
import type { IssuesIntegration, Planning } from '@platform/integrations/contract/issues.js';
import type { PlannedWork, TrackerCycle } from '@platform/integrations/contract/planned.js';
import { issuesOf } from '@platform/integrations/registry/issues-of.js';
import { log } from '@platform/logger.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import type { RepoGithub } from './types.js';

// What the dashboard reads of a tracker that plans its issues (Linear's
// projects and cycles, #101), by the issues contract (#1294): where each of
// the repo's works is planned (for the sidebar and the ficha) and the
// team's current cycle (for Hoy). Cached like the GitHub read
// (items/github.ts), and failing the same way: the previous read stays,
// with the error. A repo whose tracker doesn't plan reads nothing.

export interface RepoLinear {
  repo: string;
  // The workspace's URL key ("northwind"), from its issues' URLs.
  workspace?: string;
  fetchedAt: string;
  // By the work's key (ENG-214).
  issues: Record<string, PlannedWork>;
  cycle: TrackerCycle | null;
  // The projects and cycles a new issue can go in (#101, entrega 3).
  planning?: Planning;
  error?: string;
}

type Planned = IssuesIntegration & Required<Pick<IssuesIntegration, 'planning' | 'currentCycle' | 'plannedWorks'>>;

const plans = (issues: IssuesIntegration): issues is Planned =>
  issues.capabilities.planning && Boolean(issues.planning && issues.currentCycle && issues.plannedWorks);

// The repo's tracker, if it plans its issues; null also without a tracker.
async function planningOf(repo: string): Promise<Planned | null> {
  const found = await issuesOf(repo).catch((error: unknown) => {
    if (isIntegrationError(error, 'not_found')) return null;
    throw error;
  });

  return found && plans(found.issues) ? found.issues : null;
}

export const plansIssues = async (repo: string): Promise<boolean> => (await planningOf(repo).catch(() => null)) !== null;

async function fetchLinear(entry: RepoEntry, tracker: Planned, gh: RepoGithub | undefined): Promise<RepoLinear> {
  const keys = [...new Set((gh?.issues ?? []).flatMap((i) => (i.key && i.number === undefined ? [i.key] : [])))];
  const [works, cycle, planning] = await Promise.all([keys.length ? tracker.plannedWorks(keys) : [], tracker.currentCycle(), tracker.planning()]);
  const anyUrl = works[0]?.url ?? cycle?.works[0]?.url;
  const workspace = anyUrl ? /^https:\/\/linear\.app\/([^/]+)\//.exec(anyUrl)?.[1] : undefined;

  return {
    repo: entry.productRepo,
    ...(workspace ? { workspace } : {}),
    fetchedAt: new Date().toISOString(),
    issues: Object.fromEntries(works.map((work) => [work.id, work])),
    cycle,
    planning,
  };
}

const cache = new Map<string, { data?: RepoLinear | undefined; readAt: number; reading?: Promise<RepoLinear | undefined> | undefined }>();

export async function repoLinear(entry: RepoEntry, gh: RepoGithub | undefined, now = Date.now()): Promise<RepoLinear | undefined> {
  const entryCache = cache.get(entry.productRepo) ?? { readAt: 0 };
  cache.set(entry.productRepo, entryCache);
  if (entryCache.readAt && now - entryCache.readAt < config.dashboard.githubTtlSeconds * 1000) return entryCache.data;

  if (!entryCache.reading) {
    entryCache.reading = planningOf(entry.productRepo)
      .then((tracker) => (tracker ? fetchLinear(entry, tracker, gh) : undefined))
      .then((data) => {
        entryCache.data = data;
        entryCache.readAt = Date.now();
        return data;
      })
      .catch((error) => {
        log.error(`tablero: no se pudo leer Linear para ${entry.productRepo}`, error);
        entryCache.readAt = Date.now();
        const stale = entryCache.data ?? { repo: entry.productRepo, fetchedAt: '', issues: {}, cycle: null };
        entryCache.data = { ...stale, error: (error as Error).message.split('\n')[0] };
        return entryCache.data;
      })
      .finally(() => {
        entryCache.reading = undefined;
      });
  }
  return entryCache.data ?? entryCache.reading;
}

export function resetLinearCache(): void {
  cache.clear();
}

// Where a cycle issue stands, for Hoy's cycle card. ronin's works by what
// ronin knows of them; the team's by their state in the tracker.
export type CycleBucket = 'done' | 'ronin' | 'review' | 'blocked' | 'started' | 'todo';

export interface CycleIssueView {
  id: string;
  title: string;
  url: string;
  // The item it is in ronin, for one of its works.
  item?: string;
  project?: { id: string; name: string };
  // "ronin" for an issue ronin manages, else its assignee in Linear, else "".
  owner: string;
  bucket: CycleBucket;
}

export interface CycleView {
  repo: string;
  workspace?: string;
  team: string;
  number: number;
  name?: string;
  startsAt: string;
  endsAt: string;
  scopeHistory: number[];
  doneHistory: number[];
  issues: CycleIssueView[];
}

export function cycleView(linear: RepoLinear, gh: RepoGithub | undefined): CycleView | null {
  const cycle = linear.cycle;
  if (!cycle) return null;
  const openPrs = new Set((gh?.prs ?? []).map((pr) => pr.number));
  const issues = cycle.works.map((issue): CycleIssueView => {
    const managed = gh?.issues.find((i) => i.key === issue.id && i.status !== 'other');
    let bucket: CycleBucket;
    if (issue.state.type === 'completed') bucket = 'done';
    else if (managed?.status === 'blocked') bucket = 'blocked';
    else if (managed) bucket = managed.slices.some((s) => !s.checked && s.prNumber !== null && openPrs.has(s.prNumber)) ? 'review' : 'ronin';
    else if (issue.state.type === 'started') bucket = /review/i.test(issue.state.name) ? 'review' : 'started';
    else bucket = 'todo';
    return {
      id: issue.id,
      title: issue.title,
      url: issue.url,
      ...(managed ? { item: managed.id } : {}),
      ...(issue.project ? { project: issue.project } : {}),
      owner: managed ? 'ronin' : (issue.assignee ?? ''),
      bucket,
    };
  });
  return {
    repo: linear.repo,
    ...(linear.workspace ? { workspace: linear.workspace } : {}),
    team: cycle.team,
    number: cycle.number,
    ...(cycle.name ? { name: cycle.name } : {}),
    startsAt: cycle.startsAt,
    endsAt: cycle.endsAt,
    scopeHistory: cycle.scopeHistory,
    doneHistory: cycle.doneHistory,
    issues,
  };
}
