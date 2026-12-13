import { activeRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { sameIdentity, type ExternalRef, type IdentityRef } from '@platform/integrations/contract/common.js';
import type { CodeIntegration } from '@platform/integrations/contract/code.js';
import type { DiffThread, SubmittedReview } from '@platform/integrations/contract/code-review.js';
import { signature, withSignature } from '@platform/integrations/contract/signature.js';
import { codeOf, type RepoCode } from '@platform/integrations/registry/code-of.js';
import { log } from '@platform/logger.js';
import type { BotThread } from './types.js';

// What the review reads and writes of a PR, through the active repo's code
// integration (#970): its threads, the last commit ronin reviewed, its
// status, and the signature of what ronin writes with an account that
// doesn't tell it from a person.

export const reviewCode = (): Promise<RepoCode> => codeOf(activeRepo().productRepo);

// The number people call the change by (#12, !12): the end of its key.
export function changeNumber(key: string): number | null {
  const match = /[#!](\d+)$/.exec(key);

  return match ? Number(match[1]) : null;
}

// A login as GitHub writes it in each API (`ronin[bot]`, `app/ronin`), without case.
const loginKey = (login: string | undefined) =>
  (login ?? '')
    .trim()
    .toLowerCase()
    .replace(/^app\//, '')
    .replace(/\[bot\]$/, '');

// Whether the account is the connection's own: ronin's. Without an identity
// of its own, the configured login.
export function isRonin(code: Pick<CodeIntegration, 'actor'>, who: IdentityRef | null): boolean {
  if (!who) return false;

  const own = code.actor.identity;
  if (own) return sameIdentity(who, own);

  const key = loginKey(who.login);

  return key !== '' && key === loginKey(config.githubLogin);
}

// What ronin writes, signed when its account is the dev's (personal, #503).
export function signedBy(code: Pick<CodeIntegration, 'actor'>, body: string): string {
  if (code.actor.distinctActor) return body;

  return withSignature(body, signature({ login: config.githubLogin, name: config.githubLogin }));
}

// The REST id of a comment on GitHub (`review-comment:123`): how the actions
// of an agent still name the first comment of a thread (#257). Gone once
// they take the thread's ref.
export function restCommentId(ref: ExternalRef): number | undefined {
  const id = Number(ref.id.slice(ref.id.lastIndexOf(':') + 1));

  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

export interface ChangeThread extends BotThread {
  // Who opened it: its first comment's author.
  opener: IdentityRef | null;
}

// Every thread on the PR's diff, open and resolved, each with what the
// review reads of it; each caller filters them.
export async function threadsOf(repo: RepoCode, prNumber: number): Promise<ChangeThread[]> {
  return threadsIn(repo.code, (await repo.code.discussion(repo.change(prNumber))).threads);
}

export function threadsIn(code: Pick<CodeIntegration, 'actor'>, threads: DiffThread[]): ChangeThread[] {
  return threads.map((t) => {
    const [first, ...rest] = t.comments;
    const commentId = first ? restCommentId(first.ref) : undefined;

    return {
      id: t.ref.id,
      ref: t.ref,
      ...(commentId ? { commentId } : {}),
      body: first?.body ?? '',
      url: first?.url ?? t.url,
      opener: first?.author ?? null,
      isResolved: t.resolved,
      isOutdated: t.outdated,
      path: t.path,
      line: t.line,
      originalLine: t.originalLine,
      replies: rest.map((c) => ({ byRonin: isRonin(code, c.author), body: c.body })),
      thumbsUp: first?.reactions['+1'] ?? 0,
      thumbsDown: first?.reactions['-1'] ?? 0,
    };
  });
}

// The SHA the external review last reviewed, as ronin itself recorded it in
// the body of the review (renderReviewMarker). Only reviews carrying that
// marker count: ronin's replies on the diff leave reviews too, with
// whatever commit was current then.
const REVIEW_MARKER_SHA_RE = /<!-- ronin:review v=2 sha=([0-9a-f]{7,40})\b/;

export function lastMarkedReviewSha(code: Pick<CodeIntegration, 'actor'>, reviews: SubmittedReview[]): string | undefined {
  let latest: { sha: string; at: number } | undefined;
  for (const review of reviews) {
    if (!isRonin(code, review.author)) continue;

    const sha = REVIEW_MARKER_SHA_RE.exec(review.body)?.[1];
    // Oldest first: on a tie, the later one.
    if (sha && (!latest || review.at.getTime() >= latest.at)) latest = { sha, at: review.at.getTime() };
  }

  return latest?.sha;
}

export type ReviewStatusState = 'pending' | 'success' | 'error';

// ronin's status on the PR's head (`ronin/review` by default), for whoever
// watches its checks: running, done, failed. Informational: a failure to
// post it never stops the review, so it's only logged. Without `sha`, on
// the current head.
export async function setReviewStatus(
  prNumber: number,
  state: ReviewStatusState,
  description: string,
  opts: { sha?: string; context?: string } = {},
): Promise<void> {
  const name = opts.context ?? 'ronin/review';
  try {
    const repo = await reviewCode();
    await repo.code.setStatus(repo.change(prNumber), {
      name,
      state: state === 'error' ? 'failure' : state,
      description,
      ...(opts.sha ? { commitSha: opts.sha } : {}),
    });
  } catch (error) {
    log.error(`setReviewStatus(${prNumber}, ${name}, ${state}) falló`, error);
  }
}
