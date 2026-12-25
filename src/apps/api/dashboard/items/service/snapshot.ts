import { install } from '@platform/config/reach.js';
import { config } from '@platform/config/config.js';
import { accountName, listUsage } from '@platform/claude/claude-usage.js';
import { listQuotas, type Quota } from '@platform/quotas/quotas.js';
import { repoAgentResource } from '@platform/agents/repo-agent.js';
import { log } from '@platform/logger.js';
import { slotsInUseDb, waitingDb } from '@platform/locks/locks-db.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import { loadRepos } from '@platform/config/repos.js';
import type { RunSummary } from '@platform/agents/run-record.js';
import { timed } from '@platform/timing.js';
import { getDb } from '@platform/db/db.js';
import { listMeetings } from '@domains/meetings/meetings.js';
import { listUsers } from '@domains/access/accounts.js';
import type { PortalUser } from '@domains/access/types.js';
import { listRequests } from '@domains/portal/requests.js';
import { sees } from '@domains/access/access.js';
import type { Access } from '@domains/access/types.js';
import { forgetWorkspaces } from '@domains/access/workspace-scope.js';
import { firstSteps, workedSlugs, type FirstSteps } from '@domains/workspaces/first-steps.js';
import { readiness, workspacesReadiness, type Readiness, type WorkspaceReadiness } from '@platform/integrations/registry/credentials.js';
import { hostLoad, readTickInfo } from '@platform/agents/runs.js';
import { explorationRows, liveRuns, prsOf } from '@domains/explorations/board.js';
import { isOpen, requestRow, withTeamPr } from '@domains/portal/board.js';
import { can } from '@domains/access/team.js';
import { visibleRepos, visibleRuns } from '@domains/access/visible.js';
import { missingPortalConfig } from '@domains/portal/http.js';
import { touchViewing } from '@apps/api/jobs/watch/store.js';
import { repoGithub } from '../github.js';
import type { RepoGithub } from '../types.js';
import { githubVocabularies, repoVocabularies } from '@platform/integrations/registry/repo-vocabulary.js';
import { codeCapabilities } from '@platform/integrations/registry/code-of.js';
import { buildItems } from '../list.js';
import { finishedIssues, listedProjects } from '@domains/model/projects/store.js';
import { workItemId } from '@domains/model/keys.js';
import { projectViews } from '@apps/api/dashboard/projects/view.js';
import { cycleView, plansIssues, repoLinear } from '../linear.js';
import { repoApps } from '@domains/runtime/manifest.js';
import { mdImageHosts } from '@apps/api/dashboard/md-images.js';
import { today, WEEK_DAYS } from '../today.js';

// The sidebar and the status bar (snapshot), and Hoy.

// How far back the sidebar looks. Run records are kept 14 days.
const SIDEBAR_DAYS = 3;

// Every repo's GitHub and Linear read, started when the server comes up:
// otherwise the first visit after a restart (each deploy) waited for all of
// it — 7 s on 2026-10-20. A failed read stays in its cache, as any read's does.
export async function warmDashboard(): Promise<void> {
  await Promise.all((await loadRepos()).map(async (entry) => repoLinear(entry, await repoGithub(entry))));
}

// What waits for a slot (platform/locks/locks-db.ts).
async function waitingQueue() {
  const db = getDb();
  return timed('db', () => waitingDb(db));
}

// Each repo's agent slots, taken and its limit (its own queue, platform/locks/locks.ts),
// and the sum of them for the status bar.
async function slotsView(entries: RepoEntry[]) {
  const db = getDb();
  const used = await timed('db', () => slotsInUseDb(db));
  const repos = entries.map((entry) => ({ repo: entry.productRepo, used: used[entry.productRepo] ?? 0, limit: entry.concurrency ?? config.tickConcurrency }));
  return { used: repos.reduce((n, r) => n + r.used, 0), limit: repos.reduce((n, r) => n + r.limit, 0), repos };
}

// What each workspace still needs before ronin works in it (#501): kept
// 10 s, since every open dashboard asks every few seconds. Null without a
// database, where there are no workspaces.
let readinessMemo: {
  at: number;
  value: { all: WorkspaceReadiness[]; base: Readiness; list: Array<{ slug: string; name: string }>; first: FirstSteps | null; worked: Set<string> };
} | null = null;
// After a change in Ajustes → Workspaces: the next snapshot says it.
// The workspaces' repos too: one added or moved is in its workspace at once.
export const forgetReadiness = () => {
  readinessMemo = null;
  forgetWorkspaces();
};

// Of the workspaces of the repos the person sees: the ones that take no work
// and why, and all of them together for the notice. Before someone creates
// the first workspace (#662) there's none (`none`), and the installation's
// readiness says everything.
// `list`: every workspace, for an admin's sidebar (Ajustes → Workspaces).
// `first`: the one still being set up (#1438), for Hoy. Who isn't an admin
// is only told that it isn't ready, not which one it is.
async function integrations(
  repos: string[],
  admin: boolean,
): Promise<
  | (Readiness & {
      workspaces: Array<WorkspaceReadiness & { worked: boolean }>;
      list: Array<{ slug: string; name: string }>;
      none: boolean;
      first: FirstSteps | null;
    })
  | null
> {
  const db = getDb();
  if (!readinessMemo || Date.now() - readinessMemo.at >= 10_000) {
    const [all, base, list, first, worked] = await timed('db', () =>
      Promise.all([
        workspacesReadiness(db, config.connectionsKey),
        readiness(db, config.connectionsKey),
        db.selectFrom('workspaces').select(['slug', 'name']).orderBy('id').execute(),
        firstSteps(db, config.connectionsKey),
        workedSlugs(db),
      ]),
    );
    readinessMemo = { at: Date.now(), value: { all, base, list, first, worked } };
  }

  const { all, base, worked } = readinessMemo.value;
  const pending = readinessMemo.value.first;
  const first = admin ? pending : pending?.missing.length && !pending.others ? { ...pending, workspace: null, repos: [] } : null;
  const list = admin ? readinessMemo.value.list : [];
  const none = readinessMemo.value.list.length === 0;
  if (!all.length) return { ...base, workspaces: [], list, none, first };
  const workspaces = all.map((w) => ({ ...w, worked: worked.has(w.slug), repos: w.repos.filter((r) => repos.includes(r)) })).filter((w) => w.repos.length);
  const order = ['key', 'code', 'issues', 'agent', 'levels'];
  const missing = [...new Set(workspaces.flatMap((w) => w.missing))].sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return { ready: workspaces.every((w) => w.ready), missing, workspaces, list, none, first };
}

// The tick's last run, and its slow repos among the ones the person sees.
function tickInfoOf(repos: string[]) {
  const info = readTickInfo();
  return { ...info, slow: info.slow.filter((s) => repos.includes(s.repo)) };
}

// `firstWaitMs`: a repo GitHub is still being read of, with nothing of it
// in the base, comes without its part, and the next poll brings it
// (repoGithub). The board asks for it so; the chat, which answers once, waits.
export async function snapshot(access: Access, login: string, { firstWaitMs }: { firstWaitMs?: number } = {}) {
  const entries = await visibleRepos(access);
  const repos = entries.map((repo) => repo.productRepo);
  touchViewing(getDb(), repos);
  const runs = await visibleRuns(access, SIDEBAR_DAYS);
  // A repo's GitHub read is stale once one of its runs started or ended after it.
  const changedSince = (repo: string) => Math.max(0, ...runs.filter((run) => run.repo === repo).map((run) => Date.parse(run.endedAt ?? run.startedAt)));
  const github = await Promise.all(entries.map((entry) => repoGithub(entry, changedSince(entry.productRepo), Date.now(), { firstWaitMs })));
  // Where each work is planned, for the works the repo's read lists: not without it, or
  // it would keep a read without them.
  const linear = await Promise.all(entries.map((entry, i) => (github[i]?.reading ? undefined : repoLinear(entry, github[i]))));
  // Each work, with where its tracker plans it: state, project, cycle.
  const finished = await finishedItems(repos);
  const items = buildItems(repos, runs, github).map((built) => {
    // Finished with its project (#1352): found by searching, not on a row of its own.
    const item = built.kind === 'issue' && built.status !== 'running' && finished.has(built.id) ? { ...built, listed: false } : built;
    const issue = item.kind === 'issue' && item.key !== undefined ? linear[repos.indexOf(item.repo)]?.issues[item.key] : undefined;
    return issue ? { ...item, linear: issue } : item;
  });
  const quotas = await listQuotas();
  return {
    me: login,
    // Whether it sees everything, and through which permission it sees each repo.
    access: { admin: access.admin, repos: access.repos },
    // ronin's GitHub login, for the comments the page shows it'll write.
    ronin: config.githubLogin,
    // Personal mode (#503): issues are delegated, not assigned, and nothing is asked by comment.
    // What the installation reaches and how it works (#617).
    install: install(),
    // Whether it can manage the request portal's accounts (#114).
    portalAdmin: access.admin && missingPortalConfig(config.portal).length === 0,
    // The portal's requests still going, for the sidebar, and how many there are in all (#132).
    ...(await portalSummary(access, runs, github)),
    // The meetings that wait on someone to review what ronin proposed (#62).
    reunionesPorRevisar: (await visibleMeetings(access)).filter((m) => m.status === 'review').length,
    repos,
    // Hosts whose comment images the tablero fetches through /api/md-images.
    mdImageHosts: mdImageHosts(),
    // Where GitHub's web is, for the links the tablero builds (RONIN_GITHUB_WEB_URL).
    githubWeb: config.githubWebUrl,
    // The queue and the Claude accounts, only of the repos it sees.
    // Issues, code and an agent: what's missing, for the dashboard's notice (#501).
    integrations: await integrations(repos, access.admin),
    runner: {
      slots: await slotsView(entries),
      queue: (await waitingQueue()).filter((job) => !job.repo || repos.includes(job.repo)),
      tick: tickInfoOf(repos),
      host: hostLoad(),
    },
    usage: (await listUsage()).filter((u) => entries.some((entry) => accountName(entry.claudeConfigDir ?? '') === u.account)),
    // The quota registry (#508): the accounts above, ronin's GitHub API and
    // the Actions minutes of the repos it sees.
    quotas: visibleQuotas(quotas, entries),
    // The repos whose agents wait for their account's quota, and until when (#508).
    quotaWaits: entries.flatMap((entry) => {
      const quota = quotas.find((q) => q.resource === repoAgentResource(entry) && q.state === 'exhausted');
      return quota?.resetAt
        ? [
            {
              repo: entry.productRepo,
              resetAt: quota.resetAt,
              ...(quota.window ? { window: quota.window } : {}),
              ...(quota.resetEstimated ? { resetEstimated: true } : {}),
              // Its login, lost (#921): and how it's renewed.
              ...(quota.reason === 'login' ? { login: true, hint: typeof quota.hint === 'string' ? quota.hint : '' } : {}),
            },
          ]
        : [];
    }),
    items,
    // The trackers' projects it shows, with their issues (#954).
    projects: await listedViews(repos, login),
    // Whether it can deploy (#158): an admin, with a repo that has deploy.
    despliegues: entries.some((entry) => entry.deploy && can(access, entry.productRepo, 'desplegar')),
    // Métricas, experimental: whether it's turned on (Ajustes → General), for an admin.
    metrics: access.admin && config.metricsEnabled,
    // Each app a repo explores, with its exploration PR and whether it runs now (#155).
    exploraciones: explorationRows(entries, prsOf(entries, github), runs, await liveRuns(entries)),
    // The ones up: a paused one is only seen on its item (#898).
    previews: github.flatMap((gh) => (gh ? gh.previews.filter((p) => !p.paused).map((p) => ({ ...p, repo: gh.repo })) : [])),
    github: github.map((gh, i) => ({ repo: repos[i], fetchedAt: gh?.fetchedAt ?? null, ...(gh?.error ? { error: gh.error } : {}) })),
    // How each repo's integrations name a change and an issue (#611).
    vocabulary: await repoVocabularies(getDb(), repos).catch((error: unknown) => {
      log.error('tablero: no se pudo leer el vocabulario de las integraciones', error);
      return githubVocabularies(repos);
    }),
    // What each repo's code integration can do (#970): what it hasn't got isn't offered.
    capabilities: await codeCapabilities(repos),
    // Each repo's apps (ronin.app.json), for /spike and /spec on a new issue.
    apps: Object.fromEntries(await Promise.all(entries.map(async (entry) => [entry.productRepo, await repoApps(entry)] as const))),
    // Only the repos whose tracker plans its issues.
    linear: linear.flatMap((l) =>
      l
        ? [
            {
              repo: l.repo,
              ...(l.workspace ? { workspace: l.workspace } : {}),
              fetchedAt: l.fetchedAt || null,
              cycle: l.cycle
                ? {
                    team: l.cycle.team,
                    number: l.cycle.number,
                    ...(l.cycle.name ? { name: l.cycle.name } : {}),
                    startsAt: l.cycle.startsAt,
                    endsAt: l.cycle.endsAt,
                  }
                : null,
              ...(l.planning ? { planning: l.planning } : {}),
              ...(l.error ? { error: l.error } : {}),
            },
          ]
        : [],
    ),
  };
}

// A quota of an account a repo it sees uses, of a repo it sees, or ronin's
// GitHub API, which every repo spends.
export function visibleQuotas(quotas: Quota[], entries: RepoEntry[]): Quota[] {
  return quotas.filter((q) =>
    q.kind === 'claude'
      ? entries.some((entry) => accountName(entry.claudeConfigDir ?? '') === q.name)
      : q.kind === 'codex'
        ? entries.some((entry) => entry.codex?.account === q.name)
        : q.kind === 'actions'
          ? entries.some((entry) => entry.productRepo.toLowerCase() === q.name)
          : true,
  );
}

// The portal's requests of the repos it sees, with whoever asked each.
async function visibleRequests(access: Access) {
  const requests = (await listRequests()).filter((r) => sees(access, r.repo));
  const users = new Map<string, PortalUser>(requests.length ? (await listUsers()).map((u) => [u.id, u]) : []);
  return { requests, users };
}

// The meetings of the repos it sees (#62).
async function visibleMeetings(access: Access) {
  return (await listMeetings()).filter((m) => sees(access, m.repo));
}

async function portalSummary(access: Access, runs: RunSummary[], github: Array<RepoGithub | undefined>) {
  const { requests, users } = await visibleRequests(access);
  const entries = await visibleRepos(access);
  const prIssue = (repo: string) => github.find((gh) => gh?.repo === repo)?.prIssue;
  return {
    pedidos: requests
      .filter(isOpen)
      .map((r) => requestRow(withTeamPr(r, prIssue(r.repo)), users.get(r.userId), entries, runs))
      .sort((a, b) => b.lastAt.localeCompare(a.lastAt)),
    pedidosTotal: requests.length,
  };
}

// Hoy: the runs, and each repo's current Linear cycle, where ronin's issues
// stand by what GitHub says of them.
export async function todayWithCycles(access: Access) {
  const entries = await visibleRepos(access);
  const cycles = await Promise.all(
    entries.map(async (entry) => {
      // Without planning there's no cycle, and nothing to wait on GitHub for.
      if (!(await plansIssues(entry.productRepo))) return null;

      const gh = await repoGithub(entry);
      const linear = await repoLinear(entry, gh);
      return linear ? cycleView(linear, gh) : null;
    }),
  );
  return { ...today(await visibleRuns(access, WEEK_DAYS)), cycles: cycles.filter((c) => c !== null) };
}

// The closed issues of the projects that are finished, by their item's id.
async function finishedItems(repos: string[]): Promise<Set<string>> {
  try {
    return new Set((await finishedIssues(getDb(), repos)).map((issue) => workItemId(issue.key, issue.workspace)));
  } catch (error) {
    log.error('tablero: no se pudieron leer los issues de los proyectos terminados', error);
    return new Set();
  }
}

// What it follows, and the ones going on with an issue delegated to ronin (#954, #1352).
async function listedViews(repos: string[], login: string) {
  try {
    const db = getDb();
    return await projectViews(db, await listedProjects(db, repos, login));
  } catch (error) {
    log.error('tablero: no se pudieron leer los proyectos', error);
    return [];
  }
}
