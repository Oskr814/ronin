// Reviews and fixes on PRs ronin didn't open, and on spec PRs.
import { claimTableroMentions, releaseTableroMentions, settleTableroMention, TABLERO_MENTION_KINDS } from '@platform/commands/mentions.js';
import { waitingNumbers } from '@platform/commands/store.js';
import { runJobs } from '@platform/workers/concurrency.js';
import { byPriority } from '@platform/workers/priority.js';
import { runAgentTask } from '@platform/agents/agent-task.js';
import { reviewTask } from '@domains/review/prompts.js';
import { analyzeAsked, reviewExternal } from '@domains/review/analyze.js';
import { waitingAnalyses } from '@domains/review/present/store.js';
import { findPrsNeedingReview } from '@domains/review/external.js';
import { setReviewStatus } from '@domains/review/code.js';
import type { ReviewCandidate, TrustedFixCandidate } from '@domains/review/types.js';
import { getDb } from '@platform/db/db.js';
import { isQuotaWait, logQuotaWait, postQuotaWait, quotaWait } from '@platform/quotas/gate.js';
import { setLastReviewedSha } from '@platform/state/local-state.js';
import { concurrencyFor } from '@platform/config/config.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { log } from '@platform/logger.js';
import { JOB_CAPS, type TickJob, prJob } from '../jobs.js';

// One PR's review is fully independent of every other's and of the
// issue-tracking loop above — a failure here must never reach tick()'s
// outer catch (which would mark an unrelated issue `blocked` and email a
// human) nor stop the rest of this tick's candidates. See
// docs/superpowers/specs/2026-08-20-external-pr-review-design.md.
export async function processExternalReviewCandidate(candidate: ReviewCandidate): Promise<void> {
  // Without quota: pending, saying until when, and the next pass tries again (#508).
  const waiting = await quotaWait();
  if (waiting) {
    await postQuotaWait(candidate.prNumber, waiting, { sha: candidate.headSha }).catch((e) =>
      log.error(`pull request #${candidate.prNumber}: no se pudo poner el estado de la cuota`, e),
    );
    return;
  }

  try {
    await setReviewStatus(candidate.prNumber, 'pending', 'ronin está revisando el pull request…', { sha: candidate.headSha });
    // The agent only writes findings.json; ronin keeps what it found, and
    // publishes nothing on the PR (#1244): see domains/review/analyze.ts.
    const shown = await reviewExternal(candidate);
    await setReviewStatus(
      candidate.prNumber,
      'success',
      shown ? `Revisado: ${shown === 1 ? '1 hallazgo' : `${shown} hallazgos`} en ronin` : 'Revisado: sin hallazgos',
      {
        sha: candidate.headSha,
      },
    );
    await setLastReviewedSha(candidate.prNumber, candidate.headSha);
  } catch (error) {
    if (isQuotaWait(error)) {
      await postQuotaWait(candidate.prNumber, error, { sha: candidate.headSha }).catch((e) =>
        log.error(`pull request #${candidate.prNumber}: no se pudo poner el estado de la cuota`, e),
      );
      logQuotaWait(`external-review PR #${candidate.prNumber}`, error);
      return;
    }
    await setReviewStatus(candidate.prNumber, 'error', 'La review falló — ver logs del tick', { sha: candidate.headSha });
    log.error(`external-review failed for PR #${candidate.prNumber}`, error);
    // No SHA recorded → the next tick treats this PR as still unreviewed.
  }
}

// Counterpart to processExternalReviewCandidate for the trust-gated write
// path — see docs/superpowers/specs/2026-08-22-trusted-external-fix-comments-design.md.
// Same isolation rationale: a failure here must never reach tick()'s outer
// catch, and must never block review of any other candidate this tick.
export async function processTrustedFixCandidate(candidate: TrustedFixCandidate): Promise<void> {
  const waiting = await quotaWait();
  if (waiting) {
    await postQuotaWait(candidate.prNumber, waiting).catch((e) => log.error(`pull request #${candidate.prNumber}: no se pudo poner el estado de la cuota`, e));
    return;
  }

  // One asked from the tablero (#446) is taken here: another process may have it.
  const trigger = await claimTableroMentions(candidate.trigger);
  if (!trigger.length) return;
  candidate = { ...candidate, trigger };
  try {
    await setReviewStatus(candidate.prNumber, 'pending', 'ronin está atendiendo lo que se pidió…');
    await runAgentTask(
      reviewTask({
        type: 'fix-findings',
        from: 'person',
        pr: 'other',
        prNumber: candidate.prNumber,
        headRefName: candidate.headRefName,
        asked: candidate.trigger,
        openThreads: candidate.openThreads,
        ...(candidate.generalComments ? { generalComments: candidate.generalComments } : {}),
      }),
    );
    await setReviewStatus(candidate.prNumber, 'success', 'Pedidos atendidos');
    // Only after a successful run: one that failed goes back to waiting.
    for (const m of candidate.trigger) await settleTableroMention(m);
  } catch (error) {
    if (isQuotaWait(error)) {
      await postQuotaWait(candidate.prNumber, error).catch((e) => log.error(`pull request #${candidate.prNumber}: no se pudo poner el estado de la cuota`, e));
      await releaseTableroMentions(candidate.trigger.map((m) => m.id)).catch(() => {});
      logQuotaWait(`fix-comments-external PR #${candidate.prNumber}`, error);
      return;
    }
    await setReviewStatus(candidate.prNumber, 'error', 'No se pudo atender lo que se pidió — ver logs del tick');
    for (const m of candidate.trigger) await settleTableroMention(m, { error: (error as Error).message.slice(0, 200) }).catch(() => {});
    log.error(`fix-comments-external failed for PR #${candidate.prNumber}`, error);
  }
}

// Deliberately its own exported function, called before (and independently
// of) the ronin-PR loop: external review shares nothing with that flow, so a
// transient `listAllOpenRoninPrs` failure — which returns early from the
// issue pipeline — must not silently skip external review for the whole
// tick. See final review Fix 4.
export async function externalReviewJobs(only?: number[]): Promise<TickJob[]> {
  let reviewCandidates: ReviewCandidate[];
  let trustedFixCandidates: TrustedFixCandidate[];
  try {
    ({ reviewCandidates, trustedFixCandidates } = await findPrsNeedingReview(only));
  } catch (error) {
    log.info(`tick: findPrsNeedingReview falló, reintentando en el próximo tick: ${(error as Error).message}`);
    return [];
  }
  const analyses = await analysisJobs(only);
  // One asked for is made by its own job: the automatic one waits for the next head.
  const asked = new Set(analyses.map((j) => j.prNumber));

  return [
    ...trustedFixCandidates.map((c) => prJob('fix-findings', c.prNumber, () => processTrustedFixCandidate(c))),
    ...analyses.map((j) => j.job),
    ...reviewCandidates.filter((c) => !asked.has(c.prNumber)).map((c) => prJob('external-review', c.prNumber, () => processExternalReviewCandidate(c))),
  ];
}

// What a person asked to analyze in the chat or Archivos (#1244): the
// review, on any PR, ronin's own too. Without quota it waits, asked.
async function analysisJobs(only?: number[]): Promise<Array<{ prNumber: number; job: TickJob }>> {
  const rows = await waitingAnalyses(getDb(), activeRepo().productRepo).catch((error: unknown) => {
    log.error('tick: no se pudieron leer los análisis pedidos', error);

    return [];
  });

  return rows
    .filter((row) => !only || only.includes(row.pr))
    .map((row) => ({
      prNumber: row.pr,
      job: prJob('external-review', row.pr, async () => {
        if (await quotaWait()) return;

        await analyzeAsked(row).catch((error: unknown) => {
          if (isQuotaWait(error)) logQuotaWait(`análisis del pull request #${row.pr}`, error);
          else log.error(`análisis del pull request #${row.pr}`, error);
        });
      }),
    }));
}

// In personal mode (#503) the review's flow doesn't run, but what the dev
// asks from the dashboard on a PR this ronin didn't open (a team ronin's, a
// person's) does: only those adjustments, on the PRs that have one waiting,
// without reviewing nor answering anything else. Before, it stayed queued.
export async function askedExternalJobs(only?: number[]): Promise<TickJob[]> {
  const db = getDb();
  const waiting = (await waitingNumbers(db, activeRepo().productRepo, TABLERO_MENTION_KINDS)).filter((n) => !only || only.includes(n));
  // What's asked to analyze, too: the review doesn't run on its own here, but asked for, it does.
  const analyses = (await analysisJobs(only)).map((j) => j.job);
  if (!waiting.length) return analyses;

  let trustedFixCandidates: TrustedFixCandidate[];
  try {
    ({ trustedFixCandidates } = await findPrsNeedingReview(waiting));
  } catch (error) {
    log.info(`tick: no se pudieron leer los pedidos del tablero en los pull requests ${waiting.join(', ')}: ${(error as Error).message}`);
    return analyses;
  }
  return [...analyses, ...trustedFixCandidates.map((c) => prJob('fix-findings', c.prNumber, () => processTrustedFixCandidate(c)))];
}

export async function runExternalReviews(): Promise<void> {
  await runJobs(byPriority(await externalReviewJobs()), concurrencyFor(), JOB_CAPS);
}
