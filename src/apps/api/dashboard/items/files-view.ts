import type { ExternalRef, IdentityRef } from '@platform/integrations/contract/common.js';
import type { ChangeCommit, ChangedFile } from '@platform/integrations/contract/code-content.js';
import type { DiffSide, DiffThread as ChangeThread, PendingReview as ChangePending } from '@platform/integrations/contract/code-review.js';

// What Archivos gets of a change (#111), as the dashboard draws it: the
// contract's (#970) in the shape the page already reads. Ids are the
// refs' own, opaque to the page; a side is the diff's left (the base) or
// right (the head).

export type Side = 'LEFT' | 'RIGHT';

export type PrFile = ChangedFile;

export interface DiffComment {
  id: string;
  author: string;
  body: string;
  createdAt: string;
  url: string;
}

// A thread where the diff puts it: on a side and a line (or a range
// startLine..line), or on the whole file. `line` is null once the code
// under it changed (isOutdated); `originalLine` is where it was written.
export interface DiffThread {
  id: string;
  path: string;
  subject: 'line' | 'file';
  side: Side;
  line: number | null;
  startLine: number | null;
  originalLine: number | null;
  isResolved: boolean;
  isOutdated: boolean;
  url: string;
  comments: DiffComment[];
}

// The person's own review while only they see it.
export interface PendingComment {
  id: string;
  body: string;
  createdAt: string;
}

export interface PendingThread {
  id: string;
  path: string;
  subject: 'line' | 'file';
  side: Side;
  line: number | null;
  startLine: number | null;
  originalLine: number | null;
  // A thread the review starts, or one of the change's it replies in.
  isNew: boolean;
  comments: PendingComment[];
}

export interface PendingReview {
  id: string;
  threads: PendingThread[];
}

// A thread as the API keeps it: with its ref, which a reply or resolving it takes.
export type KeptThread = DiffThread & { ref: ExternalRef };

export interface PrFiles {
  fetchedAt: string;
  // Legacy, until items/decision.ts writes through the contract: always
  // empty, the contract doesn't give GitHub's node id.
  prId: string;
  // Who opened the PR: they can't approve it or ask for changes on it.
  author: string;
  authorRef?: IdentityRef | null;
  headSha: string;
  baseSha: string;
  files: PrFile[];
  threads: KeptThread[];
  error?: string;
}

// A PR's commit in Archivos (#946).
export interface PrCommit {
  sha: string;
  subject: string;
  author: string;
  date: string;
}

export const sideOf = (side: DiffSide): Side => (side === 'base' ? 'LEFT' : 'RIGHT');

export const sideFrom = (side: Side): DiffSide => (side === 'LEFT' ? 'base' : 'head');

export function threadView(t: ChangeThread): KeptThread {
  return {
    ref: t.ref,
    id: t.ref.id,
    path: t.path,
    subject: t.subject,
    side: sideOf(t.side),
    line: t.line,
    startLine: t.startLine,
    originalLine: t.originalLine,
    isResolved: t.resolved,
    isOutdated: t.outdated,
    url: t.url,
    comments: t.comments.map((c) => ({ id: c.ref.id, author: c.author?.login ?? '', body: c.body, createdAt: c.createdAt.toISOString(), url: c.url })),
  };
}

export function pendingView(review: ChangePending | null): PendingReview | null {
  if (!review) return null;

  return {
    id: review.ref.id,
    threads: review.threads.map((t) => ({
      id: t.ref.id,
      path: t.path,
      subject: t.subject,
      side: sideOf(t.side),
      line: t.line,
      startLine: t.startLine,
      originalLine: t.originalLine,
      isNew: t.isNew,
      comments: t.comments.map((c) => ({ id: c.ref.id, body: c.body, createdAt: c.createdAt.toISOString() })),
    })),
  };
}

export const commitView = (c: ChangeCommit): PrCommit => ({
  sha: c.sha,
  subject: c.subject,
  author: c.author?.login ?? c.authorName,
  date: c.at?.toISOString() ?? '',
});
