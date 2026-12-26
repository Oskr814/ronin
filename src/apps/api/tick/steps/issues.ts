// The issues in progress and their jobs, and the works that finished outside.
import type { TrackingIssue } from '@domains/model/types.js';
import type { PullRequestStatus } from '@domains/model/types.js';
import { readPrStatus } from '@domains/model/repo-code.js';
import { issueJobPriority } from '@platform/workers/priority.js';
import { issueResource, prResource } from '@platform/locks/locks.js';
import { getDb } from '@platform/db/db.js';
import { connectionRegistry } from '@platform/integrations/registry/registry.js';
import { issuesOf } from '@platform/integrations/registry/issues-of.js';
import { prsForIssue, workBranchOf } from '@domains/model/stack.js';
import { modelWrites } from '@domains/model/writes.js';
import { dispatchOutbox } from '@domains/model/outbox/outbox.js';
import { applyTracked, closedOutsideIssues, finishClosedOutside, ingestTracker, issuesConnectionsOf, workingWorks } from '@domains/model/ingest.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { withWorkAgent } from '@platform/agents/work-run.js';
import { log } from '@platform/logger.js';
import { targetOf, branchOf, nameOf, claim, getSlices, keyOf, trackingIssueOf } from '../work.js';
import { syncMergedSlices } from './slice-pr.js';
import { planIssue, runIssueStep } from './plan-issue.js';
import type { TickJob } from '../jobs.js';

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
      // With the agent the work runs with: its quota is the one that counts.
      const work = { workKey: keyOf(issue), ...(issue.workId ? { workId: issue.workId } : {}) };
      await withWorkAgent(work, () => runIssueStep(issue, () => planIssue(issue, allPrs)));
    },
  }));
}

// What a person did in the tracker since the last pass (domains/model/ingest.ts).
export async function ingestOutside(): Promise<void> {
  const db = getDb();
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
// description up to date in the work. The rest of what the tick needs of
// an issue comes from its work (trackingIssueOf).
export async function inProgressIssues(): Promise<TrackingIssue[]> {
  const db = getDb();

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

// The works whose issue was closed outside, in the tracker (their
// closed_outside block, domains/model/ingest.ts), finished once no PR of
// theirs is open: done, or discarded when closed as not planned. A
// bug-fix PR's "Closes #N" closes the issue when a person merges it, and
// one closed by hand with slices still unmerged is done too, once none of
// them has a PR open: nothing will move it anymore. One with a slice PR
// still open waits for that PR.
export async function finishClosedIssues(openPrs: PullRequestStatus[]): Promise<void> {
  const db = getDb();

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

  const merged = new Set<string>();
  for (const number of prNumbers) {
    const pr = await readPrStatus(number).catch((error) => {
      log.info(`pull request #${number}: no se pudo leer si se mergeó (${(error as Error).message.split('\n')[0]})`);
      return null;
    });
    const work = pr?.state === 'MERGED' ? workBranchOf(pr.headRefName) : null;
    if (work !== null) merged.add(work);
  }
  if (merged.size === 0) return;

  // Blocked ones too: closed outside by that merge, or blocked for a person whose PR merged anyway.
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

// The issues of the tracker's current cycle first (#101; Linear's), each group in
// its usual order: when there are more issues than slots
// (tickConcurrency), the cycle's get them first. Only on the cron pass — an
// event's run is about one issue anyway. A tracker without cycles, or one
// that doesn't answer, leaves the order as it was.
export async function cycleFirst(issues: TrackingIssue[]): Promise<TrackingIssue[]> {
  if (issues.length < 2) return issues;

  try {
    const tracker = (await issuesOf(activeRepo().productRepo)).issues;
    const cycle = await tracker.currentCycle?.();
    if (!cycle) return issues;

    const inCycle = new Set(cycle.works.map((work) => work.id));
    const first = issues.filter((i) => inCycle.has(keyOf(i)));
    if (first.length > 0) log.info(`ciclo ${cycle.number}: primero ${first.map(nameOf).join(', ')}`);

    return [...first, ...issues.filter((i) => !first.includes(i))];
  } catch (error) {
    log.info(`no se pudo leer el ciclo actual del tracker, sigue el orden de siempre (${(error as Error).message.split('\n')[0]})`);
    return issues;
  }
}
