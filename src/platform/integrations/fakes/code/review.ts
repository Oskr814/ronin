import type { ExternalRef, IdentityRef } from '@platform/integrations/contract/common.js';
import type { ProjectRef, Review } from '@platform/integrations/contract/code.js';
import type { ChangeComment, ChangeDiscussion, DiffSpot, DiffThread, ReviewInput, ReviewVerdict } from '@platform/integrations/contract/code-review.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import type { FakeCode } from '../code.js';
import { notFound } from '../common.js';
import type { StoredChange, StoredComment, StoredThread } from './types.js';

// A change's conversation in the fake code host (code.ts): comments,
// threads on the diff and reviews, read and written as a person or as the
// connection.

const STATE_OF: Record<ReviewVerdict, Review['state']> = { approve: 'approved', request_changes: 'changes_requested', comment: 'commented' };

export function commentView(c: StoredComment): ChangeComment {
  const reactions: Record<string, number> = {};
  for (const r of c.reactions) reactions[r.content] = (reactions[r.content] ?? 0) + 1;

  return { ref: c.ref, author: c.author, body: c.body, createdAt: c.createdAt, url: c.ref.url ?? '', reactions };
}

// Whether the code under the thread changed since it was left: its file
// isn't the same in the head.
function outdated(fake: FakeCode, change: StoredChange, thread: StoredThread): boolean {
  const head = fake.headOf(change.repo, change.branch)!;

  return thread.commitSha !== head && fake.commits.get(thread.commitSha)?.tree.get(thread.path) !== fake.commits.get(head)?.tree.get(thread.path);
}

export function threadView(fake: FakeCode, change: StoredChange, thread: StoredThread, comments: StoredComment[]): DiffThread {
  const stale = outdated(fake, change, thread);

  return {
    ref: thread.ref,
    path: thread.path,
    subject: thread.subject,
    side: thread.side,
    line: stale ? null : thread.line,
    startLine: stale ? null : thread.startLine,
    originalLine: thread.line,
    resolved: thread.resolved,
    outdated: stale,
    url: thread.ref.url ?? '',
    comments: comments.map(commentView),
  };
}

export function discussion(fake: FakeCode, change: StoredChange): ChangeDiscussion {
  const sent = change.comments.filter((c) => c.pendingOf === null);
  const threads = change.threads.flatMap((t) => {
    const comments = sent.filter((c) => c.thread === t.ref.id);

    return comments.length > 0 ? [threadView(fake, change, t, comments)] : [];
  });

  return {
    comments: sent.filter((c) => c.thread === null).map(commentView),
    reviews: change.reviews.map((r) => ({
      ref: r.ref,
      author: r.author,
      state: r.state,
      body: r.body,
      at: r.at,
      commitSha: r.commitSha,
      url: r.ref.url ?? '',
    })),
    threads,
  };
}

// The thread on the diff a comment is in, if it's there.
export function threadOf(fake: FakeCode, change: StoredChange, comment: ExternalRef): DiffThread | null {
  const found = change.comments.find((c) => c.ref.id === comment.id && c.ref.connectionId === comment.connectionId);
  const thread = found?.thread ? change.threads.find((t) => t.ref.id === found.thread) : undefined;
  if (!thread) return null;

  return threadView(
    fake,
    change,
    thread,
    change.comments.filter((c) => c.pendingOf === null && c.thread === thread.ref.id),
  );
}

// A comment's id is its change's key and its number (owner/repo#3/c7): the
// number is the fake's own across changes, so the project finds it.
export function commentRef(fake: FakeCode, project: ProjectRef, number: number): ExternalRef {
  for (const change of fake.changes.values()) {
    const found = change.repo === project.repo ? change.comments.find((c) => commentNumber(fake, c.ref) === number) : undefined;
    if (found) return { connectionId: fake.connectionId, kind: 'comment', id: found.ref.id };
  }

  return { connectionId: fake.connectionId, kind: 'comment', id: `${project.repo}#0/c${number}` };
}

export function commentNumber(fake: FakeCode, comment: ExternalRef): number | null {
  const match = comment.connectionId === fake.connectionId && comment.kind === 'comment' ? /\/c(\d+)$/.exec(comment.id) : null;

  return match ? Number(match[1]) : null;
}

// The change a comment is in: the given one, or the one of the project that has it.
export function changeOfComment(fake: FakeCode, on: ExternalRef | ProjectRef, comment: ExternalRef): StoredChange {
  if (!('repo' in on)) return fake.find(on);

  const change = [...fake.changes.values()].find((c) => c.repo === on.repo && c.comments.some((k) => k.ref.id === comment.id));
  if (!change) throw notFound('el comentario', comment.id);

  return change;
}

export function findThread(change: StoredChange, ref: ExternalRef): StoredThread {
  const thread = ref.kind === 'thread' ? change.threads.find((t) => t.ref.id === ref.id && t.ref.connectionId === ref.connectionId) : undefined;
  if (!thread) throw notFound('el hilo', ref.id);

  return thread;
}

export function findComment(change: StoredChange, ref: ExternalRef): StoredComment {
  const comment = change.comments.find((c) => c.ref.id === ref.id && c.ref.connectionId === ref.connectionId);
  if (!comment) throw notFound('el comentario', ref.id);

  return comment;
}

// A path the change touches, on a commit the change has: what a comment on
// the diff can be left on.
export function checkSpot(fake: FakeCode, change: StoredChange, spot: DiffSpot): DiffSpot {
  const commitSha = spot.commitSha ?? fake.headOf(change.repo, change.branch)!;
  const tree = fake.commits.get(commitSha)?.tree;
  if (!tree) throw new IntegrationError('invalid', `${commitSha} no es un commit de ${change.id}`);

  const base = fake.commits.get(change.mergedBase ?? fake.headOf(change.repo, change.base)!)?.tree;
  if (tree.get(spot.path) === base?.get(spot.path)) throw new IntegrationError('invalid', `${change.id} no cambia ${spot.path}`);

  return { ...spot, commitSha };
}

export function commentAs(fake: FakeCode, change: StoredChange, as: IdentityRef, body: string, spot?: DiffSpot): ExternalRef {
  return fake.addComment(change, body, { author: as, ...(spot ? { spot: checkSpot(fake, change, spot) } : {}) });
}

export function reply(fake: FakeCode, change: StoredChange, thread: ExternalRef, body: string, as: IdentityRef | null): ExternalRef {
  return fake.addComment(change, body, { author: as ?? fake.actor.identity, thread: findThread(change, thread).ref.id });
}

export function resolveThread(fake: FakeCode, change: StoredChange, ref: ExternalRef, resolved: boolean): void {
  const thread = findThread(change, ref);
  if (thread.resolved === resolved) return;

  fake.touch(change, () => (thread.resolved = resolved));
}

export function review(fake: FakeCode, change: StoredChange, input: ReviewInput, as: IdentityRef | null): ExternalRef {
  if (input.verdict !== 'comment') fake.mustBePerson(as, 'aprobar o pedir cambios');
  if (change.state !== 'open') throw new IntegrationError('conflict', `${change.id} no está abierto`);

  const author = as ?? fake.actor.identity;
  if (!author) throw new IntegrationError('invalid', 'la conexión no tiene una cuenta con la que escribir');

  const commitSha = input.commitSha ?? fake.headOf(change.repo, change.branch)!;
  const spots = (input.comments ?? []).map((c) => ({ spot: checkSpot(fake, change, { path: c.path, lines: c.lines, commitSha }), body: c.body }));
  for (const { spot, body } of spots) fake.addComment(change, body, { author, spot });

  return fake.addReview(change, { author, state: STATE_OF[input.verdict], body: input.body, commitSha });
}

export function closeChange(fake: FakeCode, change: StoredChange): void {
  if (change.state === 'merged') throw new IntegrationError('conflict', `${change.id} ya está mergeado`);
  if (change.state === 'closed') return;

  fake.touch(change, () => {
    change.state = 'closed';
    change.autoMergeBy = null;
  });
}
