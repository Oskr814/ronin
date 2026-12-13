import { randomUUID } from 'node:crypto';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import { signature, withSignature } from '@platform/integrations/contract/signature.js';
import { codeOf, type RepoCode } from '@platform/integrations/registry/code-of.js';
import { install } from '@platform/config/reach.js';
import { activeRepo } from '../agents/repo-context.js';
import { config } from '../config/config.js';

// What ronin writes on the active repo's changes as itself (#970): the
// agent's actions, its answers to mentions, its 👀. Through the repo's code
// integration, with the connection's own account (`as: null`).
//
// A comment, a thread or a review comment is still named by the number
// GitHub gave it (the run's scope, the mentions read from GitHub): the
// contract has no ref for those yet, so they're built here as GitHub's
// integration writes them (integrations/github/code/core.ts). A number is
// still a GitHub one: an issue's and a pull request's share them, and a
// comment on either goes through the change's conversation.

// The code integration of the repo the run or the pass is on.
export function activeCode(): Promise<RepoCode> {
  return codeOf(activeRepo().productRepo);
}

// The text with ronin's signature at its foot, when the account it writes
// with is the dev's (personal mode, #503): as gh-call.ts's signed().
export function asRonin(body: string): string {
  if (!install().ownAccount) return body;

  return withSignature(body, signature({ login: config.githubLogin, name: config.githubLogin }));
}

// A comment on the conversation of the issue or pull request with that
// number. Each one is new: a key nobody else writes with, on its first try.
export async function commentAsRonin(number: number, body: string, repo?: RepoCode): Promise<{ url: string }> {
  const code = repo ?? (await activeCode());
  const ref = await code.code.comment(code.change(number), asRonin(body), `ronin-comment:${randomUUID()}`, undefined, { firstTry: true });

  return { url: ref.url ?? '' };
}

// How GitHub's integration names a review comment (one on the diff) and a
// thread. Each takes the contract's ref id as it is (`review-comment:<id>`,
// `thread:<node id>`: what the review reads from the integration, #986), or
// GitHub's bare id (REST id, GraphQL node id) from what's still read from
// platform/github/.
export function diffCommentRef(repo: RepoCode, id: number | string): ExternalRef {
  return { connectionId: repo.connectionId, kind: 'comment', id: withPrefix('review-comment:', String(id)) };
}

export function threadRef(repo: RepoCode, threadId: string): ExternalRef {
  return { connectionId: repo.connectionId, kind: 'thread', id: withPrefix('thread:', threadId) };
}

function withPrefix(prefix: string, id: string): string {
  return id.startsWith(prefix) ? id : `${prefix}${id}`;
}

// A comment of the conversation (kind issue) or on the diff (review), as a
// ref; a review's own text and a request from the tablero take nothing.
export function trackedCommentRef(repo: RepoCode, comment: { id: number | string; kind: string }): ExternalRef | null {
  if (comment.kind === 'review') return diffCommentRef(repo, comment.id);
  if (comment.kind === 'issue') return { connectionId: repo.connectionId, kind: 'comment', id: String(comment.id) };

  return null;
}

// Answers where the comment was left: in its thread, for one on the diff,
// or as a new comment of the conversation otherwise (a review's own text
// has no thread). `threadId`, when the caller already has it.
export async function replyAsRonin(number: number, comment: { id: number | string; kind: string }, body: string, threadId?: string): Promise<void> {
  const repo = await activeCode();
  const change = repo.change(number);
  if (comment.kind !== 'review') {
    await commentAsRonin(number, body, repo);

    return;
  }

  const thread = threadId ? threadRef(repo, threadId) : await threadOf(repo, change, diffCommentRef(repo, comment.id));
  if (!thread) {
    await commentAsRonin(number, body, repo);

    return;
  }

  await repo.code.reply(change, thread, asRonin(body), null);
}

// The thread of the change a comment on its diff is in.
async function threadOf(repo: RepoCode, change: ExternalRef, comment: ExternalRef): Promise<ExternalRef | null> {
  const { threads } = await repo.code.discussion(change);
  const thread = threads.find((t) => t.comments.some((c) => c.ref.connectionId === comment.connectionId && c.ref.id === comment.id));

  return thread?.ref ?? null;
}
