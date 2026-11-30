// Reviews and fixes on PRs ronin didn't open, and on spec PRs.
import { markProcessed } from '@platform/state/processed-comments.js';
import { claimTableroMentions, isTableroMention, releaseTableroMentions, settleTableroMention, TABLERO_MENTION_KINDS } from '@platform/commands/mentions.js';
import { waitingNumbers } from '@platform/commands/store.js';
import { listAllOpenRoninPrs, setReviewStatus, type PullRequestStatus } from '@platform/github/github.js';
import { runJobs } from '@platform/workers/concurrency.js';
import { byPriority } from '@platform/workers/priority.js';
import { issueResource, prResource } from '@platform/locks/locks.js';
import { runAgentTask } from '@platform/agents/agent-task.js';
import { reviewTask } from '@domains/review/prompts.js';
import { runExternalReview } from '@domains/review/publish.js';
import { findPrsNeedingReview } from '@domains/review/external.js';
import type { ReviewCandidate, ThreadMentionCandidate, TrustedFixCandidate } from '@domains/review/types.js';
import { getDb } from '@platform/db/db.js';
import { isQuotaWait, logQuotaWait, postQuotaWait, quotaWait } from '@platform/quotas/gate.js';
import { setLastReviewedSha } from '@platform/state/local-state.js';
import { findSpecRevisionCandidates, processSpecRevision } from '@domains/slices/spec-revise.js';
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
    // The agent only writes findings.json; validating and publishing it
    // happens in domains/review/publish.ts. See
    // docs/DESIGN.md §4.1.
    await runExternalReview(candidate);
    await setReviewStatus(candidate.prNumber, 'success', 'Review posteada', { sha: candidate.headSha });
    await setLastReviewedSha(candidate.prNumber, candidate.headSha);
    // Only after a successful run: not being marked done is what makes
    // findUnprocessedMentions treat these same comments as unprocessed and
    // retry them on the next tick — same reasoning as the planner's own
    // loop above.
    for (const m of candidate.mentions) await markProcessed(m);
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
    await postQuotaWait(candidate.prNumber, waiting, { context: 'ronin/fix-comments' }).catch((e) =>
      log.error(`pull request #${candidate.prNumber}: no se pudo poner el estado de la cuota`, e),
    );
    return;
  }

  // One asked from the tablero (#446) is taken here: another process may have it.
  const trigger = await claimTableroMentions(candidate.trigger);
  if (!trigger.length) return;
  candidate = { ...candidate, trigger };
  try {
    await setReviewStatus(candidate.prNumber, 'pending', 'ronin está resolviendo comentarios…', { context: 'ronin/fix-comments' });
    await runAgentTask(
      reviewTask({
        type: 'fix-comments-external',
        prNumber: candidate.prNumber,
        headRefName: candidate.headRefName,
        trigger: candidate.trigger,
        openThreads: candidate.openThreads,
      }),
    );
    await setReviewStatus(candidate.prNumber, 'success', 'Comentarios atendidos', { context: 'ronin/fix-comments' });
    // Only after a successful run — same reasoning as the planner's own
    // loop: not being marked done is what makes
    // findTrustedFixCommentsCommand treat this comment as unprocessed and
    // retry it on the next tick.
    for (const m of candidate.trigger) await (isTableroMention(m) ? settleTableroMention(m) : markProcessed(m));
  } catch (error) {
    if (isQuotaWait(error)) {
      await postQuotaWait(candidate.prNumber, error, { context: 'ronin/fix-comments' }).catch((e) =>
        log.error(`pull request #${candidate.prNumber}: no se pudo poner el estado de la cuota`, e),
      );
      await releaseTableroMentions(candidate.trigger.filter(isTableroMention).map((m) => m.id)).catch(() => {});
      logQuotaWait(`fix-comments-external PR #${candidate.prNumber}`, error);
      return;
    }
    await setReviewStatus(candidate.prNumber, 'error', 'El fix-comments falló — ver logs del tick', { context: 'ronin/fix-comments' });
    for (const m of candidate.trigger.filter(isTableroMention))
      await settleTableroMention(m, { error: (error as Error).message.slice(0, 200) }).catch(() => {});
    log.error(`fix-comments-external failed for PR #${candidate.prNumber}`, error);
  }
}

// Mentions inside review threads of a non-fork PR ronin didn't open — each
// one is handled in its own thread. Same isolation as
// processTrustedFixCandidate, and the same retry: not marked done on failure.
export async function processThreadMentionCandidate(candidate: ThreadMentionCandidate): Promise<void> {
  const waiting = await quotaWait();
  if (waiting) {
    await postQuotaWait(candidate.prNumber, waiting, { context: 'ronin/thread-reply' }).catch((e) =>
      log.error(`pull request #${candidate.prNumber}: no se pudo poner el estado de la cuota`, e),
    );
    return;
  }

  try {
    await setReviewStatus(candidate.prNumber, 'pending', 'ronin está atendiendo comentarios…', { context: 'ronin/thread-reply' });
    await runAgentTask(
      reviewTask({
        type: 'thread-reply-external',
        prNumber: candidate.prNumber,
        headRefName: candidate.headRefName,
        mentions: candidate.mentions,
      }),
    );
    await setReviewStatus(candidate.prNumber, 'success', 'Comentarios atendidos', { context: 'ronin/thread-reply' });
    for (const m of candidate.mentions) await markProcessed(m);
  } catch (error) {
    if (isQuotaWait(error)) {
      await postQuotaWait(candidate.prNumber, error, { context: 'ronin/thread-reply' }).catch((e) =>
        log.error(`pull request #${candidate.prNumber}: no se pudo poner el estado de la cuota`, e),
      );
      logQuotaWait(`thread-reply-external PR #${candidate.prNumber}`, error);
      return;
    }
    await setReviewStatus(candidate.prNumber, 'error', 'La respuesta en el hilo falló — ver logs del tick', { context: 'ronin/thread-reply' });
    log.error(`thread-reply-external failed for PR #${candidate.prNumber}`, error);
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
  let threadMentionCandidates: ThreadMentionCandidate[];
  try {
    ({ reviewCandidates, trustedFixCandidates, threadMentionCandidates } = await findPrsNeedingReview(only));
  } catch (error) {
    log.info(`tick: findPrsNeedingReview falló, reintentando en el próximo tick: ${(error as Error).message}`);
    return [];
  }
  return [
    ...trustedFixCandidates.map((c) => prJob('fix-comments-external', c.prNumber, () => processTrustedFixCandidate(c))),
    ...threadMentionCandidates.map((c) => prJob('thread-reply-external', c.prNumber, () => processThreadMentionCandidate(c))),
    ...reviewCandidates.map((c) => prJob('external-review', c.prNumber, () => processExternalReviewCandidate(c))),
  ];
}

// In personal mode (#503) the review's flow doesn't run, but what the dev
// asks from the dashboard on a PR this ronin didn't open (a team ronin's, a
// person's) does: only those adjustments, on the PRs that have one waiting,
// without reviewing nor answering anything else. Before, it stayed queued.
export async function askedExternalJobs(only?: number[]): Promise<TickJob[]> {
  const db = getDb();
  if (!db) return [];
  const waiting = (await waitingNumbers(db, activeRepo().productRepo, TABLERO_MENTION_KINDS)).filter((n) => !only || only.includes(n));
  if (!waiting.length) return [];

  let trustedFixCandidates: TrustedFixCandidate[];
  try {
    ({ trustedFixCandidates } = await findPrsNeedingReview(waiting));
  } catch (error) {
    log.info(`tick: no se pudieron leer los pedidos del tablero en los pull requests ${waiting.join(', ')}: ${(error as Error).message}`);
    return [];
  }
  return trustedFixCandidates.flatMap((c) => {
    const trigger = c.trigger.filter(isTableroMention);
    return trigger.length ? [prJob('fix-comments-external', c.prNumber, () => processTrustedFixCandidate({ ...c, trigger }))] : [];
  });
}

// Mentions on the open PR of a spec ronin wrote (#241, domains/slices/spec-revise.ts).
// Uses the run's list of ronin's PRs when it has one. Same isolation as the
// other flows: a failed discovery only leaves its own jobs out.
export async function specRevisionJobs(allPrs: PullRequestStatus[] | null, only?: number[]): Promise<TickJob[]> {
  try {
    const candidates = await findSpecRevisionCandidates(allPrs ?? (await listAllOpenRoninPrs()), only);
    return candidates.map((c) => ({
      ...prJob('revise-spec', c.prNumber, () => processSpecRevision(c)),
      resources: [prResource(c.prNumber), issueResource(c.issue)],
    }));
  } catch (error) {
    log.info(`tick: no se pudieron buscar los comentarios en pull requests de spec, reintentando en el próximo tick: ${(error as Error).message}`);
    return [];
  }
}

export async function runExternalReviews(): Promise<void> {
  await runJobs(byPriority(await externalReviewJobs()), concurrencyFor(), JOB_CAPS);
}
