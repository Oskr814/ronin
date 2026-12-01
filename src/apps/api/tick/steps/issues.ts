// The issues in progress and their jobs, and the works that finished outside.
import { currentCycle, linearKey } from '@platform/linear/linear-api.js';
import { getPullRequestStatus, type TrackingIssue, type PullRequestStatus } from '@platform/github/github.js';
import { issueJobPriority } from '@platform/workers/priority.js';
import { issueResource, prResource } from '@platform/locks/locks.js';
import { getDb } from '@platform/db/db.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import { prsForIssue, workBranchOf } from '@domains/slices/stack.js';
import { findUnprocessedMentions } from '@domains/commands/mentions.js';
import { modelWrites } from '@domains/model/writes.js';
import { dispatchOutbox } from '@domains/outbox/outbox.js';
import { applyTracked, closedOutsideIssues, finishClosedOutside, ingestTracker, issuesConnectionsOf, workingWorks } from '@domains/model/ingest.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { log } from '@platform/logger.js';
import { targetOf, branchOf, nameOf, claim, getSlices, trackingIssueOf } from '../work.js';
import { syncMergedSlices } from './slice-pr.js';
import { planIssue, runIssueStep } from './plan-issue.js';
import { type TickJob, prJob } from '../jobs.js';

// One job per in-progress issue: its whole pipeline (fixes, then a possible
// new-slice start) as one unit, holding the issue — and with it every PR of
// its stack.
export function issueJobs(inProgress: TrackingIssue[], allPrs: PullRequestStatus[]): TickJob[] {
  return inProgress.map((issue) => ({
    kind: 'issue',
    label: `#${issue.number}`,
    // Ahead when one of its PRs waits on ronin for a person (#508).
    priority: issueJobPriority(prsForIssue(allPrs, branchOf(issue))),
    lock: issueResource(branchOf(issue)),
    resources: [issueResource(branchOf(issue)), ...prsForIssue(allPrs, branchOf(issue)).map((pr) => prResource(pr.number))],
    run: async () => {
      if (!(await claim(targetOf(issue)))) return; // another runner already owns this one
      // The planner decides and acts (#501): the only path, with the model.
      await runIssueStep(issue, () => planIssue(issue, allPrs));
    },
  }));
}

// What a person did in the tracker since the last pass (domains/model/ingest.ts).
export async function ingestOutside(): Promise<void> {
  const db = getDb();
  if (!db) return;
  const repo = activeRepo().productRepo;

  // One tracker failing leaves the others' reads standing.
  for (const connectionId of await issuesConnectionsOf(db, repo)) {
    try {
      const issues = await connectionRegistry().resolve(connectionId, 'issues');
      const { read, applied } = await ingestTracker({ db, repo, issues });
      if (applied > 0) log.info(`modelo: ${applied} de ${read} issue(s) cambiados afuera, anotados`);
    } catch (error) {
      log.error(`modelo: no se pudo leer lo que cambió en la conexión ${connectionId}`, error);
    }
  }
}

// The issues in progress (#501, plan B, B2b): the works the model has in
// progress or in review, without a block that stops them, each read by the
// issues contract to see it's still open and to keep its title and
// description up to date in the work. Not the labels: what the tick needs
// of an issue's labels comes from its work (trackingIssueOf).
export async function inProgressIssues(): Promise<TrackingIssue[]> {
  const db = getDb();
  // The planner decides with the model (#501, B2a): without a database there's nothing to work issues with.
  if (!db) {
    log.info(`${activeRepo().productRepo}: sin DATABASE_URL ronin no toma issues: el planificador decide con la base`);
    return [];
  }

  const registry = connectionRegistry();
  const works = await workingWorks(db, activeRepo().productRepo);
  const read = await Promise.all(
    works.map(async (work) => {
      try {
        const issues = await registry.resolve(work.connectionId, 'issues');
        const ext = await issues.get({ connectionId: work.connectionId, kind: 'work', id: work.ref.id });
        if (ext.status === 'closed') {
          // Its block, if the read of what changed missed the close: the sweep of the closed ones finishes it.
          const noted = await applyTracked(db, activeRepo().productRepo, ext);
          log.info(`${work.key}: está cerrado en el tracker, no se trabaja${noted ? '' : ' (lo termina el barrido de los cerrados)'}`);
          return null;
        }
        if (ext.title !== work.title || ext.body !== (work.body ?? '')) {
          await db.updateTable('works').set({ title: ext.title, body: ext.body }).where('id', '=', work.workId).execute();
        }
        return trackingIssueOf({ ...work, title: ext.title, url: ext.url });
      } catch (error) {
        log.info(`issue #${work.number}: no se pudo leer del tracker (${(error as Error).message.split('\n')[0]}), queda para el próximo tick`);
        return null;
      }
    }),
  );
  return read.filter((issue): issue is TrackingIssue => issue !== null);
}

// A slice PR is only processed while its issue is in progress, and that's
// where its mentions are read. Once the issue is blocked (or done with a PR
// left open), nothing read them: a /preview on Contoso/contoso#367, whose
// issue a transient gh error had blocked, went unanswered. Commands don't
// depend on the issue — findUnprocessedMentions answers /help and typos,
// launches /preview and applies /auto-merge on its own — so they're handled
// here for those PRs. A request in plain words waits for the issue to be
// back in progress, as before.
export function idleCommandJobs(allPrs: PullRequestStatus[], inProgress: TrackingIssue[]): TickJob[] {
  const active = new Set(inProgress.map((issue) => String(branchOf(issue))));
  return allPrs.flatMap((pr) => {
    const work = workBranchOf(pr.headRefName);
    if (work === null || active.has(work)) return [];
    return [
      {
        ...prJob('idle-commands', pr.number, async () => {
          await findUnprocessedMentions(pr.number).catch((error) =>
            log.error(`pull request #${pr.number}: no se pudieron leer los comandos (su trabajo no está en curso)`, error),
          );
        }),
        resources: [prResource(pr.number), issueResource(work)],
      },
    ];
  });
}

// A command on a PR (help, /preview, /resolve-conflicts, /auto-merge — see
// apps/api/webhooks/events.ts), straight to what answers it: findUnprocessedMentions,
// nothing else. Any plain-words mention it leaves is picked up by its usual
// flow; mentions.ts's claimComment keeps the two from answering one twice.
export function commandJob(prNumber: number): TickJob {
  return prJob('pr-commands', prNumber, async () => {
    await findUnprocessedMentions(prNumber).catch((error) => log.error(`pull request #${prNumber}: no se pudieron atender los comandos`, error));
  });
}

// The works whose issue was closed outside, in the tracker (their
// closed_outside block, domains/model/ingest.ts), finished once no PR of
// theirs is open: done, or discarded when closed as not planned. A
// bug-fix PR's "Closes #N" closes the issue when a person merges it, and
// one closed by hand with slices still unmerged is done too, once none of
// them has a PR open: nothing will move it anymore. One with a slice PR
// still open waits for that PR.
export async function finishClosedIssues(openPrs: PullRequestStatus[]): Promise<void> {
  const db = getDb();
  if (!db) return;

  const repo = activeRepo().productRepo;
  const open = new Set(openPrs.map((pr) => pr.number));
  for (const work of await closedOutsideIssues(db, repo)) {
    const issue = trackingIssueOf({ ...work, origin: 'assigned', options: {}, attempts: 0 });
    await syncMergedSlices(issue, openPrs);
    const pending = (await getSlices(targetOf(issue))).filter((slice) => !slice.checked);
    if (pending.some((slice) => slice.prNumber !== null && open.has(slice.prNumber))) continue;
    if (await finishClosedOutside(db, repo, targetOf(issue))) log.info(`${nameOf(issue)}: cerrado afuera y sin pull requests abiertos, termina`);
  }
}

// The works whose last change one of `prNumbers` merged, done in the
// merge's own run: its issue still open or closed outside by that merge,
// blocked or not.
// The tracker closes its issue on "Fixes ENG-12" a few seconds after the
// merge, and without this the work waited for the next pass's sweep
// (finishClosedIssues), as the read of the close comes after this run's.
// What the tracker has to show of it goes out right then, not on the
// outbox's next pass.
export async function finishMergedWorks(prNumbers: number[], openPrs: PullRequestStatus[]): Promise<void> {
  const db = getDb();
  if (!db) return;

  const merged = new Set<string>();
  for (const number of prNumbers) {
    const pr = await getPullRequestStatus(number).catch((error) => {
      log.info(`pull request #${number}: no se pudo leer si se mergeó (${(error as Error).message.split('\n')[0]})`);
      return null;
    });
    const work = pr?.state === 'MERGED' ? workBranchOf(pr.headRefName) : null;
    if (work !== null) merged.add(work);
  }
  if (merged.size === 0) return;

  // Blocked ones too: closed outside by that merge, or by a person (ronin:blocked) whose PR merged anyway.
  for (const work of await workingWorks(db, activeRepo().productRepo, { blocked: true })) {
    const issue = trackingIssueOf(work);
    if (!merged.has(String(branchOf(issue)))) continue;

    await syncMergedSlices(issue, openPrs);
    const finished = await modelWrites().finishMerged(targetOf(issue));
    if (!finished) continue;

    log.info(`${nameOf(issue)}: su último pull request se mergeó, done`);
    const sent = await dispatchOutbox(db, { registry: connectionRegistry(), concerns: { type: 'work', id: finished } }).catch((error) => {
      log.error(`${nameOf(issue)}: no se pudo reflejar el cierre en el tracker, sale en la próxima pasada del outbox`, error);
      return null;
    });
    if (sent && sent.sent > 0) log.info(`${nameOf(issue)}: cierre reflejado en el tracker`);
  }
}

// The issues of the repo's current Linear cycle first (#101), each group in
// its usual order: when there are more issues than slots
// (TICK_CONCURRENCY), the cycle's get them first. Only on the cron pass — an
// event's run is about one issue anyway. Without a Linear key, or if Linear
// fails, the order stays as it was.
export async function cycleFirst(issues: TrackingIssue[]): Promise<TrackingIssue[]> {
  const key = linearKey(activeRepo());
  if (!key || issues.length < 2) return issues;
  try {
    const cycle = await currentCycle(activeRepo(), key);
    const inCycle = new Set(cycle?.issues.flatMap((i) => (i.githubNumber !== undefined ? [i.githubNumber] : [])) ?? []);
    const first = issues.filter((i) => i.number !== null && inCycle.has(i.number));
    if (first.length > 0) log.info(`ciclo ${cycle!.number} de Linear: primero ${first.map((i) => `#${i.number}`).join(', ')}`);
    return [...first, ...issues.filter((i) => !first.includes(i))];
  } catch (error) {
    log.info(`Linear: no se pudo leer el ciclo actual, sigue el orden de siempre (${(error as Error).message.split('\n')[0]})`);
    return issues;
  }
}
