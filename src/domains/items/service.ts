import type { Discussion } from '@platform/github/github.js';
import { install } from '@platform/config/reach.js';
import { config } from '@platform/config/config.js';
import { listDecisions, type FindingDecision } from '../explorations/decisions.js';
import { listCommands, type Command } from '@platform/commands/store.js';
import type { Db } from '@platform/db/db.js';
import { accountName, listUsage } from '@platform/claude/claude-usage.js';
import { listQuotas, type Quota } from '@platform/quotas/quotas.js';
import { repoAgentResource } from '@platform/agents/repo-agent.js';
import { itemKindOf } from '@platform/github/github.js';
import { approvedHere, getInternalReviews, getOwnApprovals, type OwnApproval } from '@platform/state/local-state.js';
import { log } from '@platform/logger.js';
import { slotsInUseDb, waitingDb } from '@platform/locks/locks-db.js';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import { loadRepos } from '@platform/config/repos.js';
import type { RunSummary } from '@platform/agents/run-record.js';
import { timed } from '@platform/timing.js';
import { getDb } from '@platform/db/db.js';
import { listMeetings } from '../meetings/index.js';
import { listUsers, type PortalUser } from '../portal/accounts.js';
import { listRequests } from '../portal/requests.js';
import { sees, type Access } from '../access/access.js';
import { askReasonForRequest, listActions } from './actions.js';
import { requestBehind } from '../portal/follow.js';
import { pendingTrackerIssue } from './tracker.js';
import { closedWork, workOfChange } from './works.js';
import { forgetWorkspaces } from '../access/workspace-scope.js';
import { readiness, workspacesReadiness, type Readiness, type WorkspaceReadiness } from '@platform/integrations/registry/credentials.js';
import { HISTORY_DAYS, hostLoad, itemKey, readQueue, readTickInfo, slotsInUse } from '../runs/data.js';
import { stuckWritesOf, type StuckWrites } from '@domains/model/stuck-writes.js';
import { itemDetail, previewPrOf, refIssue, refNumbers, resolveItem, stuckScope, type ItemRef, type PreviewDetail } from './detail.js';
import { readPreviewOf } from '../previews/index.js';
import { explorationReview, isExplorationPr, type ExplorationReview } from '../explorations/review.js';
import { explorationRows, liveRuns, prsOf } from '../explorations/board.js';
import { prFiles, warmPrFiles } from './files.js';
import { repoGithub, type RepoGithub } from './github.js';
import { repoVocabularies } from './vocabulary.js';
import { buildItems, itemRunKeys } from './list.js';
import { cycleView, repoLinear } from './linear.js';
import { repoAppPaths, repoApps } from './new-issue.js';
import { isOpen, requestRow, withTeamPr } from '../portal/board.js';
import { today, WEEK_DAYS } from './today.js';
import { can } from '../access/team.js';
import { visibleRepos, visibleRuns } from '../access/visible.js';
import { missingPortalConfig } from '../portal/http.js';

// What the dashboard reads of the repos a session sees (#65): the sidebar
// and the status bar (snapshot), Hoy, and each item with what GitHub has on
// it. Every read takes the session's access (#106, access/access.ts), so it never
// reaches a repo the person can't see on GitHub. domains/items/routes.ts answers
// with it.

// How far back the sidebar looks. Run records are kept 14 days.
const SIDEBAR_DAYS = 3;

// Every repo's GitHub and Linear read, started when the server comes up:
// otherwise the first visit after a restart (each deploy) waited for all of
// it — 7 s on 2026-10-20. A failed read stays in its cache, as any read's does.
export async function warmDashboard(): Promise<void> {
  await Promise.all((await loadRepos()).map(async (entry) => repoLinear(entry, await repoGithub(entry))));
}

// What waits for a slot: from Postgres with DATABASE_URL (platform/locks/locks-db.ts).
async function waitingQueue() {
  const db = getDb();
  return db ? timed('db', () => waitingDb(db)) : readQueue();
}

// Each repo's agent slots, taken and its limit (its own queue, platform/locks/locks.ts),
// and the sum of them for the status bar.
async function slotsView(entries: RepoEntry[]) {
  const db = getDb();
  const used = db ? await timed('db', () => slotsInUseDb(db)) : slotsInUse();
  const repos = entries.map((entry) => ({ repo: entry.productRepo, used: used[entry.productRepo] ?? 0, limit: entry.concurrency ?? config.tickConcurrency }));
  return { used: repos.reduce((n, r) => n + r.used, 0), limit: repos.reduce((n, r) => n + r.limit, 0), repos };
}

// What each workspace still needs before ronin works in it (#501): kept
// 10 s, since every open dashboard asks every few seconds. Null without a
// database, where there are no workspaces.
let readinessMemo: { at: number; value: { all: WorkspaceReadiness[]; base: Readiness; list: Array<{ slug: string; name: string }> } } | null = null;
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
async function integrations(
  repos: string[],
  admin: boolean,
): Promise<(Readiness & { workspaces: WorkspaceReadiness[]; list: Array<{ slug: string; name: string }>; none: boolean }) | null> {
  const db = getDb();
  if (!db) return null;
  if (!readinessMemo || Date.now() - readinessMemo.at >= 10_000) {
    const [all, base, list] = await timed('db', () =>
      Promise.all([
        workspacesReadiness(db, config.connectionsKey),
        readiness(db, config.connectionsKey),
        db.selectFrom('workspaces').select(['slug', 'name']).orderBy('id').execute(),
      ]),
    );
    readinessMemo = { at: Date.now(), value: { all, base, list } };
  }

  const { all, base } = readinessMemo.value;
  const list = admin ? readinessMemo.value.list : [];
  const none = readinessMemo.value.list.length === 0;
  if (!all.length) return { ...base, workspaces: [], list, none };
  const workspaces = all.map((w) => ({ ...w, repos: w.repos.filter((r) => repos.includes(r)) })).filter((w) => w.repos.length);
  const order = ['key', 'code', 'issues', 'agent'];
  const missing = [...new Set(workspaces.flatMap((w) => w.missing))].sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return { ready: workspaces.every((w) => w.ready), missing, workspaces, list, none };
}

// The tick's last run, and its slow repos among the ones the person sees.
function tickInfoOf(repos: string[]) {
  const info = readTickInfo();
  return { ...info, slow: info.slow.filter((s) => repos.includes(s.repo)) };
}

export async function snapshot(access: Access, login: string) {
  const entries = await visibleRepos(access);
  const repos = entries.map((repo) => repo.productRepo);
  const runs = await visibleRuns(access, SIDEBAR_DAYS);
  // A repo's GitHub read is stale once one of its runs started or ended after it.
  const changedSince = (repo: string) => Math.max(0, ...runs.filter((run) => run.repo === repo).map((run) => Date.parse(run.endedAt ?? run.startedAt)));
  const github = await Promise.all(entries.map((entry) => repoGithub(entry, changedSince(entry.productRepo))));
  const linear = await Promise.all(entries.map((entry, i) => repoLinear(entry, github[i])));
  // Each issue ronin manages, with its Linear issue: identifier, state, project, cycle.
  const items = buildItems(repos, runs, github).map((item) => {
    const issue = item.kind === 'issue' && item.number !== undefined ? linear[repos.indexOf(item.repo)]?.issues[item.number] : undefined;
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
            },
          ]
        : [];
    }),
    items,
    // Whether it can deploy (#158): an admin, with a repo that has deploy.
    despliegues: entries.some((entry) => entry.deploy && can(access, entry.productRepo, 'desplegar')),
    // Each app a repo explores, with its exploration PR and whether it runs now (#155).
    exploraciones: explorationRows(entries, prsOf(entries, github), runs, await liveRuns(entries)),
    previews: github.flatMap((gh) => (gh ? gh.previews.map((p) => ({ ...p, repo: gh.repo })) : [])),
    github: github.map((gh, i) => ({ repo: repos[i], fetchedAt: gh?.fetchedAt ?? null, ...(gh?.error ? { error: gh.error } : {}) })),
    // How each repo's integrations name a change and an issue (#611).
    vocabulary: await repoVocabularies(getDb(), repos).catch((error: unknown) => {
      log.error('tablero: no se pudo leer el vocabulario de las integraciones', error);
      return repoVocabularies(null, repos);
    }),
    // Each repo's apps (ronin.app.json), for /spike and /spec on a new issue.
    apps: Object.fromEntries(await Promise.all(entries.map(async (entry) => [entry.productRepo, await repoApps(entry)] as const))),
    // Only the repos with a Linear key.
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
      const gh = await repoGithub(entry);
      const linear = await repoLinear(entry, gh);
      return linear ? cycleView(linear, gh) : null;
    }),
  );
  return { ...today(await visibleRuns(access, WEEK_DAYS)), cycles: cycles.filter((c) => c !== null) };
}

// An issue or PR of a repo in repos.json: what it is, and when one of its
// runs last started or ended. Null for an item that isn't one (a release's entry in Novedades).
async function itemRef(access: Access, id: string) {
  const match = /^(.+)#(\d+)$/.exec(id);
  if (!match) return workRef(access, id);
  const entry = (await visibleRepos(access)).find((repo) => repo.productRepo === match[1]);
  if (!entry) return null;
  const gh = await repoGithub(entry);
  const keys = itemRunKeys(id, gh);
  const runs = (await visibleRuns(access, HISTORY_DAYS)).filter((run) => keys.includes(itemKey(run)));
  const changedSince = Math.max(0, ...runs.map((run) => Date.parse(run.endedAt ?? run.startedAt)));
  const runKind = runs[0] ? (runs[0].issueNumber !== undefined ? 'issue' : 'pr') : undefined;
  // Neither listed nor run on lately (opened by its number): GitHub says what it is.
  const number = Number(match[2]);
  const ref = resolveItem(number, gh, runKind) ?? resolveItem(number, undefined, (await withActiveRepo(entry, () => itemKindOf(number))) ?? undefined);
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
    const pr = work.slices.map((s) => s.prNumber).find((n): n is number => n !== null && open.has(n));
    // Its runs record its work (B6b).
    const keys = [...itemRunKeys(id, gh), ...(pr !== undefined ? [`${entry.productRepo}#${pr}`] : [])];
    const runs = (await visibleRuns(access, HISTORY_DAYS)).filter((run) => keys.includes(itemKey(run)));
    const changedSince = Math.max(0, ...runs.map((run) => Date.parse(run.endedAt ?? run.startedAt)));
    const ref: ItemRef = { kind: 'work', id, key: work.key, tracker: work.tracker, ...(pr !== undefined ? { pr } : {}) };
    return { entry, ref, gh, changedSince };
  }

  return (await closedWorkRef(access, id)) ?? pendingWorkRef(access, id);
}

// A work that's done or discarded: its page still opens from a link (its
// portal request's, the person's followed ones), with its last PR.
async function closedWorkRef(access: Access, id: string) {
  const db = getDb();
  const repos = await visibleRepos(access);
  const work = db
    ? await closedWork(
        db,
        id,
        repos.map((r) => r.productRepo),
      )
    : null;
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
// its page, with the id it'll keep once delegated, in its workspace's first
// repo the person sees.
async function pendingWorkRef(access: Access, id: string) {
  const match = PENDING_ID.exec(id);
  if (!match) return null;
  const repos = await visibleRepos(access);
  const found = await pendingTrackerIssue(repos, match[1], match[2]);
  const entry = found && repos.find((r) => r.productRepo === found.repos[0]);
  if (!found || !entry) return null;
  const ref: ItemRef = { kind: 'work', id, key: found.key, tracker: found.tracker, pending: { workspace: match[1], repos: found.repos } };
  return { entry, ref, gh: await repoGithub(entry), changedSince: 0 };
}

// The item, with what GitHub has on it.
export async function itemContext(access: Access, id: string) {
  const ctx = await itemRef(access, id);
  if (!ctx) return ctx;
  const [read, internalReviewFailed, preview, stuckWrites, own] = await Promise.all([
    itemDetail(ctx.entry, ctx.ref, ctx.changedSince),
    internalReviewFailedOn(ctx),
    previewOn(ctx),
    stuckWritesOn(ctx),
    ownApprovalOn(ctx),
  ]);
  return {
    ...ctx,
    detail: {
      ...read,
      ...(own && read.pr ? { pr: approvedIn(read.pr, own) } : {}),
      ...(internalReviewFailed ? { internalReviewFailed } : {}),
      ...(preview ? { preview } : {}),
      ...(stuckWrites.length ? { stuckWrites } : {}),
    },
  };
}

// The issue's and its PR's (or the PR's and its issue's) writes that didn't
// go out, from the model (#501, §7).
async function stuckWritesOn(ctx: { entry: RepoEntry; ref: ItemRef }): Promise<StuckWrites[]> {
  const db = getDb();
  if (!db) return [];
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
    return { prNumber, users: state.users ?? [], ...(state.data ? { data: state.data } : {}), ...(state.args ? { args: state.args } : {}) };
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

// What closing the item closes, to find the portal request behind it.
export function closingRef(ref: ItemRef): { issue?: number; work?: string } {
  if (ref.kind === 'work') return { work: ref.tracker.id };

  return ref.kind === 'pr' ? {} : { issue: ref.number };
}

// The item's actions, with the repo's apps and where each one lives.
export async function actionsOf(ctx: NonNullable<Awaited<ReturnType<typeof itemContext>>>, login: string) {
  const [paths, request] = await Promise.all([repoAppPaths(ctx.entry), requestBehind(ctx.entry.productRepo, closingRef(ctx.ref))]);
  const actions = listActions(ctx.ref, ctx.gh, ctx.detail, login, Object.keys(paths), paths);

  return request ? askReasonForRequest(actions) : actions;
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

function approvedIn(pr: Discussion, own: OwnApproval): Discussion {
  if (pr.reviewDecision === 'CHANGES_REQUESTED') return pr;
  const decisions = (pr.decisions ?? []).filter((d) => d.author.toLowerCase() !== own.by.toLowerCase());
  return { ...pr, reviewDecision: 'APPROVED', decisions: [...decisions, { author: own.by, state: 'APPROVED' }] };
}

// Whether ronin's internal review failed on the head of the item's PR
// (#491): the page says so, and offers asking for it again.
async function internalReviewFailedOn(ctx: { entry: RepoEntry; ref: ItemRef; gh?: RepoGithub }): Promise<boolean> {
  const prNumber = ctx.ref.kind === 'pr' ? ctx.ref.number : ctx.ref.pr;
  const head = prNumber !== undefined ? ctx.gh?.prs.find((p) => p.number === prNumber)?.headRefOid : undefined;
  if (prNumber === undefined || !head) return false;
  try {
    return (await withActiveRepo(ctx.entry, () => getInternalReviews())).failed[prNumber] === head;
  } catch (error) {
    log.error(`tablero: no se pudo leer la review interna de ${ctx.entry.productRepo}#${prNumber}`, error);
    return false;
  }
}

export async function detail(access: Access, id: string, login: string) {
  const ctx = await itemContext(access, id);
  if (!ctx) return null;
  // `ronin`: its login, so the page can tell its comments apart. `exploration`:
  // an exploration PR, whose page has its findings to review (#93).
  const ref = ctx.ref;
  const pr = ref.kind === 'pr' ? ctx.gh?.prs.find((p) => p.number === ref.number) : undefined;
  return {
    ref: ctx.ref,
    ronin: config.githubLogin,
    ...ctx.detail,
    exploration: Boolean(pr && isExplorationPr(pr)),
    actions: await actionsOf(ctx, login),
    pedido: await requestOf(ctx.entry.productRepo, ctx.ref),
  };
}

// The portal request an issue or PR came from (#132), to link its page.
// With another tracker (#501), its work: the work itself, or the one a PR
// of it (any of its slices) belongs to in the model.
async function requestOf(repo: string, ref: ItemRef) {
  const issue = refIssue(ref);
  const pr = ref.kind === 'pr' ? ref.number : ref.pr;
  const requests = (await listRequests()).filter((r) => r.repo === repo);
  const db = getDb();
  const prWork = pr !== undefined && db && requests.some((r) => r.work) ? await workOfChange(db, repo, pr) : null;
  const request = requests.find(
    (r) =>
      (issue !== undefined && r.issue?.number === issue) ||
      (pr !== undefined && r.pr === pr) ||
      (ref.kind === 'work' && r.work?.key === ref.key) ||
      (prWork !== null && r.work?.id === prWork),
  );

  return request ? { number: request.number, title: request.title } : null;
}

// An open exploration PR of a repo in repos.json, with its findings. Null
// for anything else.
export async function explorationContext(access: Access, id: string) {
  const match = /^(.+)#(\d+)$/.exec(id);
  const entry = match && (await visibleRepos(access)).find((repo) => repo.productRepo === match[1]);
  if (!match || !entry) return null;
  const gh = await repoGithub(entry);
  const pr = gh?.prs.find((p) => p.number === Number(match[2]));
  if (!pr || !isExplorationPr(pr)) return null;
  const keys = itemRunKeys(id, gh);
  const changedSince = Math.max(
    0,
    ...(await visibleRuns(access, HISTORY_DAYS)).filter((run) => keys.includes(itemKey(run))).map((run) => Date.parse(run.endedAt ?? run.startedAt)),
  );
  return { entry, pr, review: await explorationReview(entry, pr, changedSince) };
}

// With the team's decisions kept in ronin (#446), when there's a database:
// `decisiones` is there (maybe empty) only then, and the page decides there.
// `pedidos`: what was asked on its findings from the tablero, and ronin's answers.
export async function exploration(
  access: Access,
  id: string,
): Promise<(ExplorationReview & { ronin: string; decisiones?: FindingDecision[]; pedidos?: Command[] }) | null> {
  const ctx = await explorationContext(access, id);
  if (!ctx) return null;
  const db = getDb();
  return {
    ronin: config.githubLogin,
    ...ctx.review,
    ...(db
      ? {
          decisiones: await listDecisions(db, ctx.entry.productRepo, ctx.pr.number),
          pedidos: await explorationPedidos(db, ctx.entry.productRepo, ctx.pr.number),
        }
      : {}),
  };
}

// What was asked on an exploration PR from the tablero (#446): on its findings, and general.
export async function explorationPedidos(db: Db, repo: string, prNumber: number): Promise<Command[]> {
  return (await listCommands(db, repo, [prNumber], 200)).filter((c) => c.kind === 'ficha' || c.kind === 'explore-general').reverse();
}
