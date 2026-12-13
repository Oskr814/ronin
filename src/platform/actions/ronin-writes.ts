import { randomUUID } from 'node:crypto';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import { signedAs } from '@platform/integrations/contract/signature.js';
import { codeOf, type RepoCode } from '@platform/integrations/registry/code-of.js';
import { issuesOf, type RepoIssues } from '@platform/integrations/registry/issues-of.js';
import { activeRepo } from '../agents/repo-context.js';

// What ronin writes on the active repo as itself (#970): the agent's
// actions, its answers to mentions, its 👀. Through the repo's code
// integration (its changes) and its issues integration (its issues), with
// the connection's own account (`as: null`), signed when that account is the
// dev's (personal mode, #503).
//
// A comment is still named by the number the integration gave it (the run's
// scope, the mentions): commentRef turns it into its ref, and a thread is
// found by one of its comments (threadOf).

// The code integration of the repo the run or the pass is on.
export function activeCode(): Promise<RepoCode> {
  return codeOf(activeRepo().productRepo);
}

// The issues integration of that repo.
export function activeIssues(): Promise<RepoIssues> {
  return issuesOf(activeRepo().productRepo);
}

// A key nobody else writes with: each of these comments is new, on its first try.
const newKey = () => `ronin-comment:${randomUUID()}`;

// A comment on the conversation of the change with that number.
export async function commentAsRonin(number: number, body: string, repo?: RepoCode): Promise<{ url: string }> {
  const code = repo ?? (await activeCode());
  const ref = await code.code.comment(code.change(number), signedAs(code.code.actor, body), newKey(), undefined, { firstTry: true });

  return { url: ref.url ?? '' };
}

// A comment on the repo's issue with that number. A tracker that doesn't
// number its works by repo (Linear, JIRA) has no issue #N: the number is the
// code host's, where issues and changes share them, and it goes on its
// conversation, as before.
export async function commentOnIssueAsRonin(number: number, body: string): Promise<{ url: string }> {
  const repo = await activeIssues();
  const work = repo.work(number);
  if (!work) return await commentAsRonin(number, body);

  const ref = await repo.issues.comment(work, signedAs(repo.issues.actor, body), newKey(), { firstTry: true });

  return { url: ref.url ?? '' };
}

// A comment of the conversation (kind issue) or on the diff (review), as a
// ref; a review's own text and a request from the tablero take nothing.
export function trackedCommentRef(repo: RepoCode, comment: { id: number; kind: string }): ExternalRef | null {
  if (comment.kind === 'review') return repo.code.commentRef(repo.project, comment.id, true);
  if (comment.kind === 'issue') return repo.code.commentRef(repo.project, comment.id);

  return null;
}

// The thread on the diff of the change a comment on it is in: what an
// agent names by its comment's number.
export async function threadOfComment(repo: RepoCode, number: number, commentId: number): Promise<ExternalRef | null> {
  const thread = await repo.code.threadOf(repo.change(number), repo.code.commentRef(repo.project, commentId, true));

  return thread?.ref ?? null;
}

// Answers where the comment was left: in its thread, for one on the diff,
// or as a new comment of the conversation otherwise (a review's own text
// has no thread).
export async function replyAsRonin(number: number, comment: { id: number; kind: string }, body: string): Promise<void> {
  const repo = await activeCode();
  const thread = comment.kind === 'review' ? await threadOfComment(repo, number, comment.id) : null;
  if (!thread) {
    await commentAsRonin(number, body, repo);

    return;
  }

  await repo.code.reply(repo.change(number), thread, signedAs(repo.code.actor, body), null);
}
