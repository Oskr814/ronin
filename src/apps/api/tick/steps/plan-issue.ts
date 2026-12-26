// The issue's pass with the planner deciding, and its error handling.
import { isIntegrationError } from '@platform/integrations/contract/errors.js';
import { readPrStatus } from '@domains/model/repo-code.js';
import { readRepoIssue } from '@domains/model/repo-issues.js';
import { notifyBlocker } from '@platform/notify/notifier.js';
import { runAgentTask } from '@platform/agents/agent-task.js';
import { sliceTask, type SpecText } from '@domains/develop/slices/prompts.js';
import { getDb } from '@platform/db/db.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { approvedFiles, approvedSpecOf } from '@domains/spec/approve.js';
import { aloneOf } from './alone.js';
import { askedOfPart } from './approved-specs.js';
import { toStackedPrs, prsForIssue, sliceIndexFromBranch } from '@domains/model/stack.js';
import type { PullRequestStatus, StackedPr, TrackingIssue } from '@domains/model/types.js';
import { runInternalReview } from '@domains/review/internal.js';
import { presentOwnPr } from '@domains/review/present/own.js';
import { isCancelled, isRunCut } from '@platform/agents/errors.js';
import { isQuotaWait, logQuotaWait, quotaWait } from '@platform/quotas/gate.js';
import {
  incrementChecksPendingCount,
  resetChecksPendingCount,
  recordFailureSignature,
  forgetFailureSignature,
  recordFixReport,
} from '@platform/state/local-state.js';
import { sweepAutoMerge, sweepOwnApproved } from '@domains/develop/auto-merge.js';
import { config } from '@platform/config/config.js';
import { modelWrites } from '@domains/model/writes.js';
import type { WorkTarget } from '@domains/model/types.js';
import { plannerDeps } from '../planner-deps.js';
import { describeAction } from '@domains/develop/planner/decide.js';
import type { BlockReason, Effects } from '@domains/develop/planner/types.js';
import { execute } from '@domains/develop/planner/execute.js';
import { planWork } from '@domains/develop/planner/planner.js';
import { log } from '@platform/logger.js';
import { install } from '@platform/config/reach.js';
import { targetOf, branchOf, nameOf, keyOf, taskIssueOf, prUrl, setState, finish, countAttempt, uncountAttempt, getSlices, rootBranchName } from '../work.js';
import { followWorkBase } from '@domains/develop/base-landing.js';
import { runPlan, specPathsOf } from './specs.js';
import { startSlice } from './assign.js';
import { FAILING, failingBlock } from './failing-block.js';
import { publishWork } from './publish.js';
import { recordSlice, answerMentions, syncMergedSlices, followAutonomy } from './slice-pr.js';

// The spec files the work's issue links to (adoptSpecOrigin, addSpecLinks),
// what its plan reads when it runs again: on GitHub, from its issue; on
// another tracker, from its work in the model. A direct issue has none.
export async function specPathsOfIssue(issue: TrackingIssue): Promise<string[]> {
  if (issue.direct) return [];

  const body = issue.number !== null ? (await readRepoIssue(issue.number)).body : (await modelWrites().conversation(targetOf(issue), 1)).work.body;
  return specPathsOf(body ?? '');
}

// Its spec, for the plan: the one approved in the specs git (#1141), read
// from there, or the files its issue links to in the repo.
export async function specOfIssue(issue: TrackingIssue): Promise<{ paths: string[]; files: SpecText[] }> {
  if (issue.direct) return { paths: [], files: [] };

  const approved = await approvedSpecOf(getDb(), activeRepo().productRepo, String(taskIssueOf(issue).branch));
  if (approved) return { paths: [], files: await approvedFiles(approved) };

  return { paths: await specPathsOfIssue(issue), files: [] };
}

// Whether the issue comes from a spec whose plan can run again.
function hasSpec(issue: TrackingIssue): () => Promise<boolean> {
  return async () => {
    const spec = await specOfIssue(issue);

    return spec.paths.length > 0 || spec.files.length > 0;
  };
}

// Why the planner blocks, in the words the tick uses for each case
// (docs/BLOCKING.md).
function blockReason(reason: BlockReason, pr: StackedPr | null): string {
  switch (reason) {
    case 'empty_checklist':
      return 'El trabajo no tiene partes: el plan nunca llegó a dejarlas';
    case 'orphan_task':
      return 'Hay partes sin pull request abierto ni mergeado: probablemente se cerró uno sin mergear';
    case 'base_not_root':
      return `Base del pull request del fondo del stack es "${pr?.baseRefName ?? '?'}", no "${rootBranchName()}" — el retarget automático nunca corrió`;
    case 'review_not_converging':
      return 'Feedback de review sin converger tras el límite de intentos';
    case 'checks_never_reported':
      return 'CI nunca reportó resultados tras el límite de reintentos';
    case 'checks_failing':
      return 'E2E fallando persistentemente tras el límite de reintentos';
    case 'same_failure':
      return 'La misma falla de CI se repite: fix-e2e no la está cambiando';
    case 'not_converging':
      return 'E2E sin converger: cada intento falla distinto, pero se agotó el tope de intentos';
  }
}

// The branch the work was delegated on (#1040), first: once it lands, its
// changes move to the main branch. Only the work's own changes; a failure
// leaves them as they are until the next pass.
async function followBase(issue: TrackingIssue, openPrs: PullRequestStatus[]): Promise<PullRequestStatus[]> {
  try {
    const moved = new Map((await followWorkBase(targetOf(issue), nameOf(issue), prsForIssue(openPrs, branchOf(issue)))).map((p) => [p.number, p]));

    return openPrs.map((p) => moved.get(p.number) ?? p);
  } catch (error) {
    log.error(`${nameOf(issue)}: no se pudo seguir su rama base`, error);
    return openPrs;
  }
}

// The issue's pass with the planner deciding (#501, S3 step 3). First what
// happened outside: merged slices and the stack's PRs in the checklist and
// the model. Then the planner reads the model and decides, and
// domains/develop/planner/execute.ts carries it out: the model is written (B2c),
// and the tracker shows it by the outbox.
//
// What's asked on a PR comes only from the tablero (#831), and the planner
// sees it: it answers that first, and then reads and decides again, as the
// tick reads the PR again after answering.
export async function planIssue(issue: TrackingIssue, openPrs: PullRequestStatus[]): Promise<void> {
  const stopped = await modelWrites().stopped(targetOf(issue));
  if (stopped) {
    log.info(`${nameOf(issue)}: tiene un bloqueo abierto (${stopped}), el planificador no lo toca`);
    return;
  }
  const allPrs = await syncMergedSlices(issue, await followBase(issue, openPrs));
  const prs = new Map<number, StackedPr>();
  for (const stacked of toStackedPrs(prsForIssue(allPrs, branchOf(issue)))) {
    await recordSlice(issue, stacked);
    prs.set(stacked.number, stacked);
  }
  // Paused (#973): its PRs wait for a person, the autonomy's merge too.
  if (!(await modelWrites().paused(targetOf(issue)))) await followAutonomy(issue, [...prs.values()]);

  let planned = await planWork(plannerDeps(hasSpec(issue), { requests: true }), targetOf(issue));
  if (!planned) {
    log.info(`${nameOf(issue)}: el modelo todavía no lo tiene; el planificador lo toma en la próxima pasada`);
    return;
  }
  log.info(`${nameOf(issue)}: el planificador decide ${planned.actions.map(describeAction).join(', ') || 'nada'}`);

  const numberOf = (change: string) => {
    const number = planned!.numbers.get(change);
    if (number === undefined) throw new Error(`el planificador nombró ${change}, que no está entre los cambios abiertos de ${nameOf(issue)}`);
    return number;
  };
  const prOf = async (change: string): Promise<StackedPr> => {
    const number = numberOf(change);
    const known = prs.get(number);
    if (known) return known;
    const status = await readPrStatus(number);
    return { ...status, sliceIndex: sliceIndexFromBranch(status.headRefName) ?? 0 };
  };

  const effects: Effects = {
    startTask: async (position) => {
      const slice = (await getSlices(targetOf(issue))).find((s) => s.index === position - 1);
      if (!slice) throw new Error(`${nameOf(issue)}: el checklist no tiene la parte ${position}`);
      log.info(`${nameOf(issue)}: arrancando parte ${position} (${slice.title})`);
      await startSlice(issue, slice.index, slice.title);
    },
    publish: async () => {
      log.info(`${nameOf(issue)}: publicando lo que dejó su corrida`);
      await publishWork(issue);
    },
    plan: async () => {
      log.info(`${nameOf(issue)}: sin partes y con spec, corro su plan`);
      await modelWrites().awaitPlan(targetOf(issue));
      const spec = await specOfIssue(issue);
      await runPlan(taskIssueOf(issue), spec.paths, spec.files);
    },
    finish: async () => {
      log.info(`${nameOf(issue)}: todas las partes mergeadas, done`);
      await finish(targetOf(issue));
    },
    block: async (reason, change) => {
      const pr = change ? await prOf(change) : null;
      await notifyBlocker({
        issueUrl: issue.url,
        ...(pr ? { prUrl: prUrl(pr.number), excerpt: `Pull request #${pr.number}` } : {}),
        ...(pr && FAILING.includes(reason) ? await failingBlock(pr.number) : {}),
        reason: blockReason(reason, pr),
        cause: reason,
      });
      await setState(targetOf(issue), 'blocked');
    },
    internalReview: async (change) => {
      const pr = await prOf(change);
      try {
        await runInternalReview(
          {
            number: issue.number,
            key: keyOf(issue),
            ...(issue.workId ? { workId: issue.workId } : {}),
            ...(await askedOfPart(issue, { pr: pr.number })),
            ...(await aloneOf(issue, pr.number)),
          },
          pr,
        );
      } catch (error) {
        if (isQuotaWait(error)) {
          await modelWrites().quotaWait(targetOf(issue), error, pr.number);
          logQuotaWait(`review interna del pull request #${pr.number}`, error);
        } else if (!isCancelled(error)) log.error(`review interna del pull request #${pr.number}: falló`, error);
        return;
      }
      // With the dev's own account there's no auto-merge (#592, #617): the
      // sweep would go over every PR of the repo, a team ronin's too. Only
      // what the dev approved in ronin (#658).
      if (!install().ownAccount) {
        await sweepAutoMerge().catch((error) => log.error(`auto-merge: no se pudo revisar después de la review interna de #${pr.number}`, error));
      } else {
        await sweepOwnApproved().catch((error) => log.error(`aprobado en ronin: no se pudo revisar después de la review interna de #${pr.number}`, error));
      }
      // Still open, it waits for a person: its presentation, ready for them.
      const now = await readPrStatus(pr.number).catch(() => null);
      if (now?.state === 'OPEN')
        await presentOwnPr(now.number, now.headRefOid).catch((error) => log.error(`presentación del pull request #${pr.number}: no se pudo pedir`, error));
    },
    fixChecks: async (change) => {
      const number = numberOf(change);
      let summary = '';
      const task = sliceTask({ type: 'fix-e2e', issue: taskIssueOf(issue), prNumber: number });
      await onPr(targetOf(issue), number, () => runAgentTask({ ...task, onReport: (report) => void (summary = report.summary) }));
      await recordFixReport(number, summary);
    },
    // As the tick answers them: its status on the PR, the run, and the PR read again.
    answer: async (change) => {
      const pr = await prOf(change);
      prs.set(pr.number, await answerMentions(issue, pr));
    },
    count: async (change, what) => {
      if (what === 'attempts') await countAttempt(targetOf(issue), numberOf(change));
      else await incrementChecksPendingCount(numberOf(change));
    },
    uncount: async (change) => {
      await uncountAttempt(targetOf(issue), numberOf(change)).catch((e) =>
        log.info(`${change}: no se pudo descontar el intento (${(e as Error).message.split('\n')[0]})`),
      );
    },
    recordFailure: async (change, signature) => void (await recordFailureSignature(numberOf(change), signature)),
    forgetFailure: (change, signature) => forgetFailureSignature(numberOf(change), signature),
    resetChecksPending: (change) => resetChecksPendingCount(numberOf(change)),
    waitQuota: async (change) => {
      const waiting = await quotaWait();
      if (waiting) await modelWrites().quotaWait(targetOf(issue), waiting, change ? numberOf(change) : undefined);
    },
    isCut: isRunCut,
  };
  await execute(planned.snapshot, planned.actions, effects);
  if (!planned.actions.some((a) => a.kind === 'answer')) return;

  // Answered: the rest, with the PRs as they are now.
  planned = await planWork(plannerDeps(hasSpec(issue), { requests: false }), targetOf(issue));
  if (!planned) return;
  log.info(`${nameOf(issue)}: el planificador decide ${planned.actions.map(describeAction).join(', ') || 'nada'}`);
  await execute(planned.snapshot, planned.actions, effects);
}

// An agent's run on a PR of the issue: cut by the quota, the work's block
// in the model names the PR. The error goes on to the caller.
async function onPr(work: WorkTarget, prNumber: number, run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (error) {
    if (isQuotaWait(error)) await modelWrites().quotaWait(work, error, prNumber);
    throw error;
  }
}

// Shared error handling for a unit of per-issue work: transient Claude quota
// retries forever, any other unhandled exception counts against
// issueErrorRetryLimit before escalating to a human block. Used by both
// passes in tick() below so neither has to duplicate this policy.
//
// The limit counts errors in a row: a step that goes through resets the
// counter, so errors days apart never add up to a block.
export async function runIssueStep(issue: TrackingIssue, step: () => Promise<void>): Promise<void> {
  try {
    await step();
    // Its attempts come from the work (trackingIssueOf).
    if (issue.attempts > 0) {
      await modelWrites()
        .resetAttempts(targetOf(issue))
        .catch((error) => log.info(`${nameOf(issue)}: no se pudo reiniciar el contador de errores (${(error as Error).message.split('\n')[0]})`));
    }
  } catch (error) {
    // A monthly spend/usage cap is transient and resolves on its own —
    // skip this issue for this tick instead of blocking it on a human;
    // quota comes back and a later tick picks up where this left off.
    if (isQuotaWait(error)) {
      await modelWrites().quotaWait(targetOf(issue), error);
      logQuotaWait(`${nameOf(issue)}`, error);
    } else if (isCancelled(error)) {
      // A person cancelled it (#1192): paused, and not a failure of the work.
      log.info(`${nameOf(issue)}: ${error.message} El trabajo queda pausado.`);
    } else if (isIntegrationError(error, 'transient') || isIntegrationError(error, 'rate_limited')) {
      // Same for GitHub or the network failing for a moment: not counted.
      log.info(
        `${nameOf(issue)}: GitHub falló de forma pasajera (${(error as Error).message.split('\n').slice(0, 2).join(' — ')}), reintentando en un tick posterior`,
      );
    } else {
      const reason = `Excepción no manejada procesando el issue: ${(error as Error).message}`;
      // This escalation path itself writes (the attempts, the block) and
      // calls gh (notifyBlocker), and gh can fail transiently too (e.g.
      // a bare HTTP 499 from `gh issue view` — a client-closed-request-style
      // network blip, not a real API error). Without this try/catch, that
      // second failure went unhandled here, escaped this function, and
      // escaped the uncaught `for` loop in tick() below — aborting the
      // entire tick (every other in-progress issue skipped that cycle) over
      // one transient network hiccup. Discovered live. Same treatment as
      // AgentQuotaError above: log and let the next tick retry: it'll
      // re-run step() from scratch, so this issue isn't stuck either way.
      try {
        const attempts = await modelWrites().countAttempt(targetOf(issue));
        if (attempts <= config.issueErrorRetryLimit) {
          log.info(`${nameOf(issue)}: ${reason} (intento ${attempts}/${config.issueErrorRetryLimit}, reintentando en un tick posterior)`);
        } else {
          await notifyBlocker({ issueUrl: issue.url, reason, cause: 'exception' });
          await setState(targetOf(issue), 'blocked');
        }
      } catch (escalationError) {
        log.info(
          `${nameOf(issue)}: ${reason} (además falló el manejo de la excepción: ${(escalationError as Error).message}; reintentando en un tick posterior)`,
        );
      }
    }
  }
  await modelWrites()
    .release(targetOf(issue), config.runnerId)
    .catch((error) => log.error(`${nameOf(issue)}: no se pudo soltar el trabajo`, error));
}
