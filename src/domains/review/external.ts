import { isCommitAvailable, fetchCommit, pruneReviewedPins } from '@platform/git/worktree.js';
import { getLastReviewedSha, pruneLastReviewedSha } from '@platform/state/local-state.js';
import { refuseTableroMention, tableroMentions } from '@platform/commands/mentions.js';
import { activeRepo } from '@platform/agents/repo-context.js';
import { runWithConcurrency } from '@platform/workers/concurrency.js';
import type { RepoCode } from '@platform/integrations/registry/code-of.js';
import { log } from '@platform/logger.js';
import type { SubmittedReview } from '@platform/integrations/contract/code-review.js';
import type { IdentityRef } from '@platform/integrations/contract/common.js';
import { isRonin, lastMarkedReviewSha, reviewCode, threadsIn } from './code.js';
import { generalComments } from './general.js';
import type { ReviewCandidate, TrustedFixCandidate } from './types.js';

// The last reviewed SHA as the PR shows it (ronin's review marker), else the
// local cache — which also covers reviews published before the marker
// existed. Unusable unless the commit is in the local object store.
async function resolvePreviousSha(repo: RepoCode, prNumber: number, reviews: SubmittedReview[], localSha: string | undefined): Promise<string | undefined> {
  const sha = lastMarkedReviewSha(repo.code, reviews) ?? localSha;
  if (!sha) return undefined;
  if (await isCommitAvailable(sha)) return sha;
  await fetchCommit(sha);
  if (await isCommitAvailable(sha)) return sha;
  log.info(`external-review pull request #${prNumber}: el último SHA revisado (${sha.slice(0, 7)}) no está disponible, se revisa completo`);
  return undefined;
}

// How many open PRs findPrsNeedingReview evaluates at once — only reads,
// well under GitHub's secondary rate limits.
const DISCOVERY_CONCURRENCY = 6;

// How many open PRs it looks at: more, and it says so in the log.
const OPEN_PR_LIMIT = 300;

interface ExternalPr {
  number: number;
  headRefName: string;
  headRefOid: string;
  baseRefName: string;
  isCrossRepository: boolean;
  author: IdentityRef | null;
}

// Every open PR ronin did NOT open (author excluded, not branch-name-filtered
// — see docs/superpowers/specs/2026-08-20-external-pr-review-design.md), and
// not a draft. A PR without an author (a deleted account) is never ronin's.
async function openExternalPrs(repo: RepoCode): Promise<ExternalPr[]> {
  const open = await repo.code.listChanges(repo.project, { state: 'open', first: OPEN_PR_LIMIT });
  if (open.length === OPEN_PR_LIMIT) log.error(`findPrsNeedingReview: alcanzó el límite de ${OPEN_PR_LIMIT}, puede haber pull requests no traídos`);

  return open.flatMap((pr) => {
    if (pr.draft || isRonin(repo.code, pr.author)) return [];

    return [{ number: pr.number, headRefName: pr.branch, headRefOid: pr.headSha, baseRefName: pr.base, isCrossRepository: pr.fromFork, author: pr.author }];
  });
}

// Separate module from tick.ts (orchestrator) and the code integration.
// Only fetches openThreads for PRs it's actually going to re-review
// (skips the extra GraphQL call for the common case: a PR with no new
// commits and nothing asked from the tablero since last time).
//
// `only` narrows it to those PRs — an event handler's, for the PR its event
// is about (see tick.ts's Scope).
export async function findPrsNeedingReview(only?: number[]): Promise<{
  reviewCandidates: ReviewCandidate[];
  trustedFixCandidates: TrustedFixCandidate[];
}> {
  const start = Date.now();
  const repo = await reviewCode();
  const open = await openExternalPrs(repo);
  const prs = only ? open.filter((pr) => only.includes(pr.number)) : open;
  // Entries for PRs that are no longer open are dead weight — drop them here
  // rather than in a separate cron; this is the one place that already knows
  // the full set of currently-open external PRs. Not on a narrowed run: the
  // list it has isn't every open PR.
  if (!only) {
    await pruneLastReviewedSha(prs.map((pr) => pr.number));
    await pruneReviewedPins(prs.map((pr) => pr.number));
  }
  // Every PR is evaluated independently, several at once: each costs a
  // handful of sequential reads, and one after another they were most of
  // an idle tick. Results are kept in the PRs' own order.
  const results: Array<{ review?: ReviewCandidate; fix?: TrustedFixCandidate }> = prs.map(() => ({}));
  await runWithConcurrency(
    prs.map((pr, index) => ({ pr, index })),
    DISCOVERY_CONCURRENCY,
    async ({ pr, index }) => {
      // Per-PR isolation: one flaky GraphQL/API call or malformed response must
      // not throw out of the whole loop and zero out review for every other
      // candidate this tick.
      try {
        // Listed once and used for both decisions below.
        const [asked, lastSha] = await Promise.all([tableroMentions(activeRepo().productRepo, pr.number), getLastReviewedSha(pr.number)]);
        // An adjustment asked from the tablero (#446) is a change ronin pushes:
        // on a fork's branch it can't, and says so where it was asked.
        if (pr.isCrossRepository) for (const m of asked) await refuseTableroMention(m, 'Este pull request viene de un fork: no puedo subir commits a su rama.');
        else if (asked.length > 0) {
          // Every open thread goes with what was asked (#995), including ones
          // ronin itself opened in an earlier automatic review — the person
          // asking gets to decide the bot's own past findings are fair game
          // too, unlike on ronin's own PR (which only ever sees threads it
          // didn't open itself). With fix-comments they're what's asked; with a
          // request in words, the agent answers the ones it touches.
          // With them, the general comments and the reviews' text (#1080).
          const talk = await repo.code.discussion(repo.change(pr.number));
          const openThreads = threadsIn(repo.code, talk.threads)
            .filter((t) => !t.isResolved)
            .map((t) => ({ id: t.id, ...(t.commentId ? { commentId: t.commentId } : {}), body: t.body }));
          const general = generalComments(repo.code, talk, { author: pr.author, skip: asked.map((m) => m.id) });
          results[index].fix = {
            prNumber: pr.number,
            headRefName: pr.headRefName,
            trigger: asked,
            openThreads,
            ...(general.length ? { generalComments: general } : {}),
          };
          return;
        }
        if (lastSha === pr.headRefOid) return;
        const discussion = await repo.code.discussion(repo.change(pr.number));
        const previousSha = await resolvePreviousSha(repo, pr.number, discussion.reviews, lastSha);
        const threadHistory = threadsIn(repo.code, discussion.threads)
          .filter((t) => isRonin(repo.code, t.opener))
          .map(({ opener: _opener, ...thread }) => thread);
        const openThreads = threadHistory.filter((t) => !t.isResolved).map((t) => ({ id: t.id, ref: t.ref, body: t.body, ...(t.url ? { url: t.url } : {}) }));
        results[index].review = {
          prNumber: pr.number,
          headRefName: pr.headRefName,
          headSha: pr.headRefOid,
          baseRefName: pr.baseRefName,
          ...(previousSha ? { previousSha } : {}),
          threadHistory,
          openThreads,
          mentions: [],
          canExecute: !pr.isCrossRepository,
        };
      } catch (error) {
        log.error(`findPrsNeedingReview: pull request #${pr.number} falló al evaluar elegibilidad, se salta este tick`, error);
      }
    },
  );
  const reviewCandidates = results.flatMap((r) => (r.review ? [r.review] : []));
  const trustedFixCandidates = results.flatMap((r) => (r.fix ? [r.fix] : []));
  log.metric('review_discovery', {
    durationMs: Date.now() - start,
    openPrs: prs.length,
    reviewCandidates: reviewCandidates.length,
    trustedFixCandidates: trustedFixCandidates.length,
  });
  return { reviewCandidates, trustedFixCandidates };
}
