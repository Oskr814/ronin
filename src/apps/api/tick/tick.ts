import { ensureCloned } from '@platform/git/clone.js';
import type { TrackingIssue } from '@domains/model/types.js';
import type { PullRequestStatus } from '@domains/model/types.js';
import { openRoninPrs } from '@domains/model/repo-code.js';
import { openChangeNumbers } from '@domains/model/open-changes.js';
import { resetTickMetrics, getTickAgentMetrics } from '@platform/agents/metrics.js';
import { runJobs } from '@platform/workers/concurrency.js';
import { byPriority } from '@platform/workers/priority.js';
import { issueResource, pinResources, unpinResources } from '@platform/locks/locks.js';
import { getDb } from '@platform/db/db.js';
import { readiness, type Missing } from '@platform/integrations/registry/credentials.js';
import { canLaunch, githubWait } from '@platform/quotas/gate.js';
import { pruneFailureSignatures, pruneInternalReviewedSha } from '@platform/state/local-state.js';
import { sweepOrphanedWorktrees } from '@platform/git/worktree.js';
import { sweepWorkshops } from '@platform/agents/workshop.js';
import { maybeLaunchNightlyExploration } from '@domains/explorations/schedule.js';
import { sweepPreviews } from '@domains/previews/preview.js';
import { sweepSpecs } from '@domains/spec/lifecycle.js';
import { sweepChatDirs, sweepChatFiles } from '@domains/chat/cleanup.js';
import { sweepChats } from '@domains/chat/lifecycle.js';
import { sweepParts } from '@domains/chat/summary.js';
import { branchOfConversation } from '@apps/api/dashboard/chat/viewed.js';
import { followDeploys } from '@domains/deploys/follow.js';
import { autoDeploy } from '@domains/deploys/auto.js';
import { sweepPortalRequests } from '@domains/portal/launch.js';
import { sweepPortalSessions } from '@domains/portal/sessions.js';
import { expirePortalRequests } from '@domains/portal/expire.js';
import { sweepMeetings } from '@domains/meetings/launch.js';
import { sweepOrders } from '@domains/ordering/launch.js';
import { sweepMeetingSessions } from '@domains/meetings/sessions.js';
import { sweepOldPresentations } from '@domains/review/present/cleanup.js';
import { sweepAsks } from '@domains/review/asks/read.js';
import { closeChangesOfClosed, keepWantedChanges } from '@domains/review/companion/launch.js';
import { sweepAutoMerge, sweepOwnApproved } from '@domains/develop/auto-merge.js';
import { concurrencyFor, config } from '@platform/config/config.js';
import { settleQuotaBlocks } from '@domains/model/quota-blocks.js';
import { activeRepo, withActiveRepo } from '@platform/agents/repo-context.js';
import { loadRepos } from '@platform/config/repos.js';
import { log } from '@platform/logger.js';
import { GITHUB_SPAN, githubOpsOf, measure, TRACKER_SPAN, trackerOpsOf, type Measurement } from '@platform/timing.js';
import { slowDiscovery, timedPart } from './discovery-timing.js';
import { host } from '@platform/host/host.js';
import { install } from '@platform/config/reach.js';
import { branchOf } from './work.js';
import { startApprovedSpecs } from './steps/approved-specs.js';
import { discoverDelegatedIssues } from './steps/assign.js';
import { externalReviewJobs, askedExternalJobs } from './steps/review.js';
import { spikeJobs, explorationPrJobs, updateJobs } from './steps/issue-commands.js';
import { JOB_CAPS, guarded } from './jobs.js';
import { issueJobs, ingestOutside, inProgressIssues, finishClosedIssues, finishMergedWorks, cycleFirst } from './steps/issues.js';
import { followLinkedPrs, linkImportedPrs } from './steps/linked.js';
import { completeProjects } from '@domains/model/projects/complete.js';
import { followProjects } from '@domains/model/projects/sync.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import { type Flow, type Scope, repoStep, numbersOf } from './scope.js';

// What the tick exports, from the module of each step.
export { type Flow, type Scope } from './scope.js';
export { type TickJob } from './jobs.js';
export { specPathsOf } from './steps/specs.js';
export { agentTaskFor, discoverDelegatedIssues, needsMoreInfo } from './steps/assign.js';
export { askedExternalJobs, externalReviewJobs, processExternalReviewCandidate, processTrustedFixCandidate, runExternalReviews } from './steps/review.js';
export { branchOf, nameOf, targetOf, trackingIssueOf } from './work.js';
export { cycleFirst, finishClosedIssues, finishMergedWorks } from './steps/issues.js';
export {
  explorationPrJobs,
  launchExploreCandidate,
  launchPrototypeCandidate,
  processSpikeCandidate,
  runSpikes,
  spikeJobs,
  updateJobs,
} from './steps/issue-commands.js';
export { planIssue, runIssueStep, specPathsOfIssue } from './steps/plan-issue.js';

// Best-effort — prints "unknown" rather than throwing if this checkout ever
// runs without a .git dir (e.g. a packaged install). Exists so a stale
// `dist/` (built from a commit behind origin/main) shows up in the log
// instead of silently running old logic — see
// docs/superpowers/specs/2026-07-28-stacked-prs-design.md, discovered while
// debugging issue #228 stalling on stale code.
async function currentCommit(): Promise<string> {
  try {
    const { stdout } = await host().exec('git', ['rev-parse', '--short', 'HEAD']);
    return stdout.trim();
  } catch {
    return 'unknown';
  }
}

// Measured (platform/timing.ts): its steps, its discovery, its jobs and how much
// of it went to GitHub go in tick_complete.
async function tickOneRepo(scope?: Scope): Promise<void> {
  if (!(await integrationsReady())) return;
  return measure((measurement) => tickRepo(scope, measurement));
}

// A workspace needs its integrations before ronin works in it (#501): one
// for issues, chosen by hand; one for code, and an agent, with their
// credentials. Until then nothing of the repo runs, by tick or by event,
// and the dashboard says what's missing.
const MISSING_TEXT: Record<Missing, string> = {
  key: 'RONIN_CONNECTIONS_KEY en .env',
  code: 'una conexión de código con su credencial',
  issues: 'una integración de issues elegida',
  agent: 'un agente con su credencial',
  levels: 'el modelo de cada nivel de su agente',
};

async function integrationsReady(): Promise<boolean> {
  const db = getDb();
  const repo = activeRepo().productRepo;
  const { ready, missing } = await readiness(db, config.connectionsKey, repo);
  if (!ready) log.info(`${repo}: ronin no toma trabajo hasta que tenga ${missing.map((m) => MISSING_TEXT[m]).join(', ')} (Ajustes → Workspaces)`);
  return ready;
}

// What personal mode doesn't run (#503): reviews of other people's PRs and
// of spec PRs, explorations, and the entries in Novedades of the deploys.
const PERSONAL_OFF: ReadonlySet<Flow> = new Set<Flow>(['review', 'exploration', 'updates']);

// ronin's open pull requests as the sweeps read them, with the numbers the
// model had open then.
interface SweptPrs {
  numbers: string;
  prs: PullRequestStatus[];
}

// The numbers the model has open, to compare; null if they can't be read.
async function openNumbers(): Promise<string | null> {
  try {
    return (await openChangeNumbers(activeRepo().productRepo)).sort((a, b) => a - b).join(',');
  } catch {
    return null;
  }
}

// The sweeps read them seconds before the discovery: the same read, unless
// the model has others open since (one just published) or auto-merge merged
// one (`swept` is null then).
async function openPrsAgain(swept: SweptPrs | null): Promise<PullRequestStatus[]> {
  if (swept && (await openNumbers()) === swept.numbers) return swept.prs;

  return openRoninPrs();
}

async function tickRepo(scope: Scope | undefined, measurement: Measurement): Promise<void> {
  const start = Date.now();
  const steps: Record<string, number> = {};
  resetTickMetrics();
  // Taking only what's delegated (#503, #617), ronin works only on what the
  // dev delegated: no review of other people's PRs, no specs, explorations,
  // portal or deploys.
  const personal = install().takes === 'delegated';
  const runs = (flow: Flow) => (!scope || scope.flows.includes(flow)) && !(personal && PERSONAL_OFF.has(flow));
  // A flow personal mode leaves off, for what the dev asked from the dashboard only.
  const asksPersonal = (flow: Flow) => personal && (!scope || scope.flows.includes(flow));
  if (scope) log.info(`evento en ${activeRepo().productRepo}: ${scope.flows.join(', ')} sobre ${scope.resources.join(', ')}`);
  else log.info(`tick start (commit ${await currentCommit()}, repo ${activeRepo().productRepo})`);
  // Out of GitHub API calls, every step would fail one by one: the pass
  // waits for the reset instead, and nothing counts an attempt (#508).
  if (await githubWait()) return;
  // Not cloned yet (#688): its workspace's GitHub came after it was added.
  if (!(await ensureCloned(activeRepo().productRepo, activeRepo().productRepoPath))) return;

  let justStarted: TrackingIssue[] = [];
  await repoStep(
    scope,
    'assign',
    async () => {
      justStarted = [
        // Approved in ronin (#1141): asked for, in either mode.
        ...(await startApprovedSpecs()),
        ...(await discoverDelegatedIssues()),
      ];
    },
    steps,
  );

  // What closed PRs leave behind: issues a merge finished, previews, and
  // the worktrees of slices no longer open — sweepOrphanedWorktrees skips
  // the issues another process holds right now (see its own comment).
  // The sweeps' read, for the discovery to use again (openPrsAgain).
  let swept: SweptPrs | null = null;
  await repoStep(
    scope,
    'sweeps',
    async () => {
      const numbers = await openNumbers();
      const open = await openRoninPrs().catch((error) => {
        log.error('no se pudieron leer los pull requests abiertos de ronin', error);
        return null;
      });
      if (open && numbers !== null) swept = { numbers, prs: open };
      // A merge's run: its work done right then (finishMergedWorks).
      const merged = scope ? numbersOf(scope.resources, 'pr') : [];
      if (open && merged.length > 0)
        await finishMergedWorks(merged, open).catch((error) => log.error('no se pudieron cerrar los issues que terminó el merge', error));
      if (open) await finishClosedIssues(open).catch((error) => log.error('no se pudieron cerrar los issues ya terminados', error));
      await linkImportedPrs();
      await followLinkedPrs().catch((error) => log.error('no se pudieron seguir los pull requests vinculados', error));
      await sweepPreviews().catch((error) => log.error('previews: no se pudieron barrer las de pull requests cerrados', error));
      const db = getDb();
      await sweepSpecs(db).catch((error) => log.error('specs: no se pudieron retomar las conversaciones que esperaban', error));
      await sweepChats(db, branchOfConversation).catch((error) => log.error('chat: no se pudieron retomar las conversaciones que esperaban', error));
      await sweepParts(db).catch((error) => log.error('chat: no se pudieron cerrar las conversaciones de las partes mergeadas', error));
      if (!scope) await sweepAsks(db).catch((error) => log.error('review: no se pudo leer lo que se pidió en los pull requests mergeados', error));
      if (!scope) await sweepChatDirs(db).catch((error) => log.error('chat: no se pudo borrar lo que dejaron las conversaciones sin uso', error));
      // The trackers' projects (#954): read again on each pass, not on each event.
      if (!scope) {
        const issuesOf = (id: string) => connectionRegistry().resolve(id, 'issues');
        await followProjects(db, issuesOf, activeRepo().productRepo).catch((error) => log.error('proyectos: no se pudieron leer de sus trackers', error));
        // The ones ronin made, once all of their issues are finished (#1352).
        await completeProjects(db, issuesOf, activeRepo().productRepo).catch((error) => log.error('proyectos: no se pudieron completar', error));
      }
      try {
        if (!open) return;
        await sweepOrphanedWorktrees(open);
        const workshops = await sweepWorkshops(open);
        if (workshops.length) log.info(`taller: borrados los de ${workshops.join(', ')}, sin pull request abierto`);
        const repo = activeRepo().productRepo;
        const kept = await keepWantedChanges(db, repo).catch((error) => {
          log.error('taller: no se pudieron apartar los cambios sin enviar', error);
          return [];
        });
        if (kept.length)
          log.info(`taller: los cambios sin enviar de ${kept.map((n) => `#${n}`).join(', ')} pasan a una rama aparte: una corrida de ronin necesita el taller`);
        const closed = await closeChangesOfClosed(db, repo).catch((error) => {
          log.error('taller: no se pudieron cerrar los cambios de pull requests cerrados', error);
          return [];
        });
        if (closed.length) log.info(`taller: ${closed.map((n) => `#${n}`).join(', ')} se cerraron con cambios sin enviar`);
        await pruneFailureSignatures(open.map((pr) => pr.number));
        await pruneInternalReviewedSha(open.map((pr) => pr.number));
      } catch (error) {
        log.error('worktrees: no se pudieron barrer los de pull requests cerrados', error);
      }
    },
    steps,
  );
  // Before the flows, so a merge doesn't wait behind a long review run. In
  // personal mode (#503) the PRs are the dev's: only the ones they approved
  // in ronin (#658), never the ones with auto-merge on.
  await repoStep(
    scope,
    'auto-merge',
    async () => {
      // One that failed may have merged something before.
      const merged = await (personal ? sweepOwnApproved() : sweepAutoMerge()).catch((error) => {
        log.error(
          personal
            ? 'aprobado en ronin: no se pudieron revisar los pull requests aprobados'
            : 'auto-merge: no se pudieron revisar los pull requests con auto-merge',
          error,
        );
        return true;
      });
      if (merged) swept = null;
    },
    steps,
  );
  // The releases published from the dashboard (#158): how their workflow ended.
  if (activeRepo().deploy && !personal)
    await repoStep(scope, 'deploys', () => followDeploys().catch((error) => log.error('deploy: no se pudieron seguir los despliegues', error)), steps);
  // The portal requests' merged PRs, out on their own (#353): on the cron
  // pass only, so what merged meanwhile goes out together.
  if (!scope && !personal && activeRepo().deploy?.auto) await repoStep(scope, 'deploys', () => autoDeploy(), steps);

  // What this run's jobs are narrowed to — the event's resources, plus any
  // issue its assignment just started.
  const resources = scope ? [...scope.resources, ...justStarted.map((issue) => issueResource(branchOf(issue)))] : null;
  let inProgress: TrackingIssue[] = [];
  let allPrs: PullRequestStatus[] | null = null;
  let discoveryMs: number | undefined;
  let jobsMs: number | undefined;
  // What each part of the discovery took (#1049): `discoveryMs` alone said
  // 75 s and not where.
  const discovery: Record<string, number> = {};
  const part = <T>(name: string, fn: () => T | Promise<T>) => timedPart(discovery, name, fn);
  try {
    const discoveryStart = performance.now();
    if (runs('issues')) {
      // What a person did in the tracker, before deciding with the model.
      await part('ingest', () => ingestOutside().catch((error) => log.error('modelo: no se pudo leer lo que cambió en los issues', error)));
      inProgress = await part('inProgress', () => inProgressIssues());
      // Merge in whatever this same run just moved to in-progress
      // (startApprovedSpecs/discoverDelegatedIssues above), so a
      // freshly-assigned issue starts this tick and not the next one.
      // By its branch: a work of another tracker (Linear, its issue synced
      // to GitHub) comes from the model without a number, and the spec that
      // just started it has its number. Both were one issue and two jobs
      // started the same slice at once.
      for (const issue of justStarted) {
        if (!inProgress.some((i) => String(branchOf(i)) === String(branchOf(issue)))) inProgress.push(issue);
      }
      if (!scope) {
        inProgress = await cycleFirst(inProgress);
        log.info(`${inProgress.length} issue(s) en progreso`);
      }
      // One batched read for every issue's stack: the changes the model has
      // open, read by number (openRoninPrs), not a listing of the
      // repository's open PRs, which took minutes in one with thousands. Without
      // it no issue job is built: that failure is shared by every issue (not
      // attributable to any one of them), so it gets the same treatment as
      // AgentQuotaError: log and retry next run, never escalate.
      try {
        allPrs = await part('openPrs', () => openPrsAgain(swept));
      } catch (error) {
        log.info(`no se pudieron leer los pull requests abiertos de ronin, reintentando en la próxima corrida: ${(error as Error).message}`);
      }
    }
    // Only starts a separate process (see domains/explorations/schedule.ts), so it
    // never holds this tick up; a failure here is logged, never escalated.
    if (!personal)
      await repoStep(
        scope,
        'nightly',
        () => maybeLaunchNightlyExploration().catch((error) => log.error('exploración nocturna: no se pudo lanzar', error)),
        steps,
      );

    // Every flow's discovery at once, then all of their work in one pool:
    // a long external review no longer holds back an issue's quick fix, a
    // /spike or a release's entry in Novedades, and nothing waits for a whole other flow
    // to finish first. The flows share nothing, and each discovery handles
    // its own failure — one of them failing only leaves its own jobs out.
    const prs = resources ? numbersOf(resources, 'pr') : undefined;
    const issues = resources ? numbersOf(resources, 'issue') : undefined;
    const discovered = await Promise.all([
      runs('issues') && allPrs ? part('issues', () => issueJobs(inProgress, allPrs!)) : [],
      runs('review') ? part('review', () => externalReviewJobs(prs)) : asksPersonal('review') ? part('review', () => askedExternalJobs(prs)) : [],
      runs('issue-commands') ? part('issueCommands', () => spikeJobs(issues)) : [],
      runs('updates') ? part('updates', () => updateJobs()) : [],
      runs('exploration') ? part('exploration', () => explorationPrJobs()) : [],
    ]);
    const jobs = discovered.flat().filter((job) => !resources || job.resources.some((r) => resources.includes(r)));
    discoveryMs = Math.round(performance.now() - discoveryStart);
    const slow = slowDiscovery(discoveryMs, discovery);
    if (slow) log.info(slow);
    const jobsStart = performance.now();
    // What a person waits on first, then new work, then the background
    // (workers/priority.ts, #508); each kind's cap and the repo's slots
    // still say how many at once.
    await runJobs(byPriority(jobs).map(guarded), concurrencyFor(), JOB_CAPS);
    jobsMs = Math.round(performance.now() - jobsStart);
  } finally {
    // Always emitted, even when a discovery failed — durationMs vs.
    // agentRunsDurationMs is what tells whether a tick was mostly spent
    // waiting on sequential `claude -p` runs (an argument for parallelizing
    // them) or on something else entirely.
    const { agentRuns, agentRunsDurationMs } = getTickAgentMetrics();
    const github = measurement.spans.get(GITHUB_SPAN);
    const tracker = measurement.spans.get(TRACKER_SPAN);
    log.metric(scope ? 'event_complete' : 'tick_complete', {
      durationMs: Date.now() - start,
      issuesInProgress: inProgress.length,
      agentRuns,
      agentRunsDurationMs,
      repo: activeRepo().productRepo,
      steps,
      discoveryMs,
      discovery,
      jobsMs,
      githubMs: Math.round(github?.ms ?? 0),
      githubCalls: github?.count ?? 0,
      githubOps: githubOpsOf(measurement.spans),
      trackerMs: Math.round(tracker?.ms ?? 0),
      trackerCalls: tracker?.count ?? 0,
      trackerOps: trackerOpsOf(measurement.spans),
    });
  }
}

// Entry point invoked once per cron run (see index.ts): the reconciliation
// pass, over every flow and everything in them — it picks up whatever no
// event handler did (a webhook that never arrived, a runner that was down)
// and the periodic work no event starts (sweeps, nightly exploration).
// Every repo at once, each in its own withActiveRepo (an AsyncLocalStorage,
// so they never see each other's), with its own queue of agent slots
// (locks.ts): a repo with a lot of work never holds another's back. A repo
// whose tick throws is logged and skipped for this run; it never stops the
// rest of repos.json from ticking.
// `repo`: only that one (a probe saw it change, #503); the sweeps across
// every repo run anyway, they read only the database.
export async function tick(opts: { repo?: string } = {}): Promise<void> {
  // The model's blocks of a quota that came back (#501): across every repo, once.
  await settleModelQuotas().catch((error) => log.error('modelo: no se pudieron resolver los bloqueos de cuota', error));
  // Portal requests (#114) whose worker died: across every repo, once.
  await sweepPortalRequests().catch((error) => log.error('portal: no se pudieron revisar los pedidos en curso', error));
  // Those waiting on the person (#404): a reminder, or cancelled.
  await expirePortalRequests().catch((error) => log.error('portal: no se pudieron revisar los pedidos en espera', error));
  // The agent's sessions of the ended ones (#841).
  await sweepPortalSessions().catch((error) => log.error('portal: no se pudieron borrar las sesiones de los pedidos terminados', error));
  // Meetings (#62) still to read whose worker died, likewise.
  await sweepMeetings().catch((error) => log.error('reuniones: no se pudieron revisar las reuniones por leer', error));
  // The order of issues delegated together (#1146), likewise.
  await sweepOrders().catch((error) => log.error('orden: no se pudieron revisar los grupos por ordenar', error));
  await sweepMeetingSessions().catch((error) => log.error('reuniones: no se pudieron borrar las sesiones de las reuniones terminadas', error));
  // The chat's attachments (#1079), once their conversation goes 90 days unused.
  await sweepChatFiles(getDb())
    .then((n) => n && log.info(`chat: borrados los adjuntos de ${n} conversación(es) sin uso`))
    .catch((error) => log.error('chat: no se pudieron borrar los adjuntos de las conversaciones sin uso', error));
  await sweepOldPresentations().catch((error) => log.error('presentación: no se pudo borrar lo que dejó el recorrido de antes', error));
  const repos = (await loadRepos()).filter((r) => !opts.repo || r.productRepo === opts.repo);
  await Promise.all(
    repos.map(async (repo) => {
      try {
        await withActiveRepo(repo, () => tickOneRepo());
      } catch (error) {
        log.error(`tick: ${repo.productRepo} falló, sigue con el resto: ${(error as Error).message}`);
      }
    }),
  );
}

async function settleModelQuotas(): Promise<void> {
  const db = getDb();

  const resolved = await settleQuotaBlocks(db, { source: 'tick' }, async (resource) => !resource.startsWith('model:') && (await canLaunch(resource)).ok);
  if (resolved > 0) log.info(`modelo: ${resolved} bloqueo(s) de cuota resueltos, la cuota volvió`);
}

// One event's run, in its own process (apps/api/webhooks/handler.ts) inside
// withActiveRepo. Takes every resource of the scope first, waiting for
// whoever holds them, so everything it reads after is fresh. `onPinned`
// runs once it has them, before reading anything.
export async function runScoped(scope: Scope, onPinned: () => Promise<void> = async () => {}): Promise<void> {
  await pinResources(scope.resources);
  try {
    await onPinned();
    await tickOneRepo(scope);
  } finally {
    await unpinResources();
  }
}
