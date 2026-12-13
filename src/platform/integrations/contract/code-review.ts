import type { ExternalRef, IdentityRef } from './common.js';
import type { ProjectRef } from './code.js';

// A change's conversation and its review (#970): the comments, the reviews
// sent, the threads on the diff, and what a person writes there from the
// dashboard. A write with `as: IdentityRef` goes with that person's own
// credential (as merge does): the integration records them as its author,
// and its rules judge them. `as: null` goes with the connection's own
// account: ronin's review, its replies.
//
// Comments, reviews and threads are refs of the change's connection;
// what's in their id is each integration's, and it stays: the core can keep
// it to know a comment again. Every write on one of them takes the change
// too, where the integration needs it to find it.

// The diff's two sides: the base's lines and the head's.
export type DiffSide = 'base' | 'head';

// Where on the diff: lines of one side (a range, startLine to line), or
// the whole file without `lines`.
export interface DiffLines {
  side: DiffSide;
  line: number;
  startLine?: number;
}

export interface DiffPlace {
  path: string;
  lines?: DiffLines;
}

// A place on the diff of one commit: the one the person was looking at, so
// the lines are the ones they saw. The head, without it.
export interface DiffSpot extends DiffPlace {
  commitSha?: string;
}

export interface ChangeComment {
  ref: ExternalRef;
  author: IdentityRef | null;
  body: string;
  createdAt: Date;
  url: string;
  // With capabilities.reactions, how many of each there are ('+1', '-1',
  // 'eyes'…); empty without it.
  reactions: Record<string, number>;
}

export type SubmittedReviewState = 'approved' | 'changes_requested' | 'commented' | 'dismissed';

// A review someone sent: never a pending one.
export interface SubmittedReview {
  ref: ExternalRef;
  author: IdentityRef | null;
  state: SubmittedReviewState;
  body: string;
  at: Date;
  // The commit it was left on.
  commitSha: string;
  url: string;
}

// The comments on one place of the diff, as a conversation of their own.
export interface DiffThread {
  ref: ExternalRef;
  path: string;
  subject: 'line' | 'file';
  side: DiffSide;
  // On the current head; null on the whole file, or once the code under
  // it changed (outdated).
  line: number | null;
  startLine: number | null;
  // Where it was written, which stays when it's outdated.
  originalLine: number | null;
  resolved: boolean;
  outdated: boolean;
  url: string;
  // The ones sent, the oldest first; someone's pending ones never show.
  comments: ChangeComment[];
}

export interface ChangeDiscussion {
  // The change's conversation, the oldest first.
  comments: ChangeComment[];
  // Every review sent, the oldest first; not only the latest of each person.
  reviews: SubmittedReview[];
  threads: DiffThread[];
}

export type ReviewVerdict = 'approve' | 'request_changes' | 'comment';

export interface ReviewInput {
  verdict: ReviewVerdict;
  body: string;
  // The commit reviewed: the head, without it.
  commitSha?: string;
  // Comments on lines of that commit's diff, sent with the review.
  comments?: Array<{ path: string; lines: DiffLines; body: string }>;
}

// A person's review while only they see it (GitHub's pending review,
// GitLab's draft notes): one per person and change.
export interface PendingComment {
  ref: ExternalRef;
  body: string;
  createdAt: Date;
}

export interface PendingThread {
  ref: ExternalRef;
  path: string;
  subject: 'line' | 'file';
  side: DiffSide;
  line: number | null;
  startLine: number | null;
  originalLine: number | null;
  // A thread the review starts, or one of the change's it replies in.
  isNew: boolean;
  comments: PendingComment[];
}

export interface PendingReview {
  ref: ExternalRef;
  threads: PendingThread[];
}

export interface ChangeConversation {
  // Read with the connection's own credential.
  discussion(ref: ExternalRef): Promise<ChangeDiscussion>;
  // Only the threads on the diff, as discussion() gives them, without
  // reading the conversation and the reviews.
  threads(ref: ExternalRef): Promise<DiffThread[]>;
  // The thread on the diff a comment of the change is in, as threads()
  // gives it; null when it's in the conversation, or isn't there.
  threadOf(ref: ExternalRef, comment: ExternalRef): Promise<DiffThread | null>;
  // The ref of a comment the integration names by a number (a webhook, an
  // agent's answer, a run's mentions), without reading it: one of the
  // conversation or, with `onDiff`, one on the diff (GitHub numbers the two
  // apart). commentNumber gives the number back. A thread is named by its
  // first comment's: threadOf(change, commentRef(project, n, true)).
  commentRef(project: ProjectRef, number: number, onDiff?: boolean): ExternalRef;
  // The number of a comment's ref, as commentRef takes it; null for a ref
  // that isn't a comment of this connection's.
  commentNumber(comment: ExternalRef): number | null;
  // A person's comment, in the conversation or on the diff (a line, a
  // range or the whole file).
  commentAs(ref: ExternalRef, as: IdentityRef, body: string, spot?: DiffSpot): Promise<ExternalRef>;
  // A reply in a thread, as a person or, with null, as the connection.
  reply(ref: ExternalRef, thread: ExternalRef, body: string, as: IdentityRef | null): Promise<ExternalRef>;
  // Already like that: nothing.
  resolveThread(ref: ExternalRef, thread: ExternalRef, resolved: boolean, as: IdentityRef | null): Promise<void>;
  // A review sent at once. Approving or asking for changes is a person's
  // decision, like merging: as the connection's own account (null, or its
  // identity when it's distinct from a person), forbidden. A review that
  // only comments can go as the connection: ronin's.
  review(ref: ExternalRef, input: ReviewInput, as: IdentityRef | null): Promise<ExternalRef>;
  // Closes it without merging; its branch stays. Already closed: nothing;
  // merged: conflict.
  closeChange(ref: ExternalRef, as: IdentityRef | null): Promise<void>;
}

// Iff capabilities.pendingReview. Each goes as the person, on their own
// pending review; a person without one gets null, or one started on the
// spot's commit when they add to it.
export interface PendingReviews {
  pendingReview(ref: ExternalRef, as: IdentityRef): Promise<PendingReview | null>;
  addPendingComment(ref: ExternalRef, as: IdentityRef, spot: DiffSpot, body: string): Promise<ExternalRef>;
  addPendingReply(ref: ExternalRef, thread: ExternalRef, as: IdentityRef, body: string): Promise<ExternalRef>;
  editPendingComment(ref: ExternalRef, comment: ExternalRef, as: IdentityRef, body: string): Promise<void>;
  deletePendingComment(ref: ExternalRef, comment: ExternalRef, as: IdentityRef): Promise<void>;
  // Sends it, with the verdict and the body; the same rule as review for
  // approving. Without one pending: not_found (review() sends one at once).
  submitPendingReview(ref: ExternalRef, as: IdentityRef, verdict: ReviewVerdict, body: string): Promise<ExternalRef>;
  // Throws it away. None pending: nothing.
  discardPendingReview(ref: ExternalRef, as: IdentityRef): Promise<void>;
}

// Iff capabilities.viewedFiles: the files a person marked as already seen.
// One that changed since goes back to unseen, if the integration does so.
export interface ViewedFiles {
  viewedFiles(ref: ExternalRef, as: IdentityRef): Promise<string[]>;
  setFileViewed(ref: ExternalRef, as: IdentityRef, path: string, viewed: boolean): Promise<void>;
}

// Iff capabilities.reactions: as the connection, on a comment of a change.
// `on` is the change, or only its project when the caller has the comment
// and not its change (a comment a webhook named): the integration finds it
// with what its ref says, or not_found where it needs the change.
export interface Reaction {
  content: string;
  by: IdentityRef;
  at: Date;
}

export interface Reactions {
  // Already there: nothing.
  react(on: ExternalRef | ProjectRef, comment: ExternalRef, content: string): Promise<void>;
  reactionsOf(on: ExternalRef | ProjectRef, comment: ExternalRef): Promise<Reaction[]>;
}
