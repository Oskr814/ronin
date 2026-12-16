import { pullPaths } from './pull-code.js';
import type { SimRecords } from './state-records.js';
import {
  SimHttpError,
  validationFailed,
  type SimItem,
  type SimPull,
  type SimReview,
  type SimReviewComment,
  type SimReviewState,
  type SimThread,
  type SimUser,
} from './state-types.js';

// A pull request's review threads and pending reviews (#1018), as GitHub
// keeps them: every comment on the diff is in a thread, a reply goes in
// its thread, and a pending review's comments are only its author's until
// it's sent. In git mode a thread is outdated once its file changed.

type Pull = SimItem & { pull: SimPull };

export interface NewThread {
  body: string;
  path: string;
  // null (with no startLine): on the whole file.
  line: number | null;
  startLine?: number | null;
  side?: 'LEFT' | 'RIGHT';
  commitId: string;
  // A pending review's id: the comment waits in it.
  reviewId?: number | null;
}

const invalid = (field: string, message?: string) =>
  validationFailed([{ resource: 'PullRequestReviewComment', field, code: message ? 'custom' : 'invalid', ...(message ? { message } : {}) }]);

function newComment(sim: SimRecords, by: SimUser, thread: SimThread, body: string, review: SimReview | null): SimReviewComment {
  const id = sim.id();
  const now = sim.now();

  return {
    id,
    nodeId: `PRRC_${id}`,
    body,
    user: by,
    createdAt: now,
    updatedAt: now,
    reactions: [],
    path: thread.path,
    line: thread.line,
    startLine: thread.startLine,
    side: thread.side,
    commitId: review?.commitId ?? thread.commitId,
    threadId: thread.id,
    reviewId: review?.id ?? null,
    pending: review?.state === 'PENDING',
  };
}

function pendingOf(item: Pull, reviewId: number | null | undefined, by: SimUser): SimReview | null {
  if (reviewId === null || reviewId === undefined) return null;

  const review = item.pull.reviews.find((r) => r.id === reviewId);
  if (!review || review.user.login !== by.login) throw new SimHttpError(404, 'Not Found');

  return review;
}

// A comment that starts a thread. In git mode the file has to be one the
// pull request changes, as GitHub asks.
export function addThread(sim: SimRecords, item: Pull, by: SimUser, input: NewThread): SimReviewComment {
  const startLine = input.startLine ?? null;

  if (!sim.repo(item.repo).shas.has(input.commitId)) throw invalid('commit_id');
  if (!input.path) throw invalid('path');
  if (input.line !== null && !(input.line > 0)) throw invalid('line');
  if (startLine !== null && (input.line === null || !(startLine > 0 && startLine <= input.line))) throw invalid('start_line');

  const paths = pullPaths(sim, item, input.commitId);
  if (paths && !paths.includes(input.path)) throw invalid('pull_request_review_thread.path', 'could not be resolved');

  const review = pendingOf(item, input.reviewId, by);
  const id = sim.id();
  const thread: SimThread = {
    id,
    nodeId: `PRRT_${id}`,
    path: input.path,
    subjectType: input.line === null ? 'FILE' : 'LINE',
    side: input.side ?? 'RIGHT',
    line: input.line,
    startLine,
    commitId: input.commitId,
    resolved: false,
    comments: [],
  };
  const comment = newComment(sim, by, thread, input.body, review);

  thread.comments.push(comment);
  item.pull.threads.push(thread);
  item.pull.reviewComments.push(comment);
  if (!comment.pending) sim.touch(item);

  return comment;
}

export function addReply(sim: SimRecords, item: Pull, thread: SimThread, by: SimUser, body: string, reviewId: number | null): SimReviewComment {
  if (!body) throw invalid('body');

  const comment = newComment(sim, by, thread, body, pendingOf(item, reviewId, by));

  thread.comments.push(comment);
  item.pull.reviewComments.push(comment);
  if (!comment.pending) sim.touch(item);

  return comment;
}

// The thread or the comment on the diff with that node id, and its pull request.
export function findThread(sim: SimRecords, nodeId: string): { item: Pull; thread: SimThread } | null {
  for (const item of pulls(sim)) {
    const thread = item.pull.threads.find((t) => t.nodeId === nodeId);
    if (thread) return { item, thread };
  }

  return null;
}

export function findReviewComment(sim: SimRecords, key: { nodeId?: string; id?: number }): { item: Pull; comment: SimReviewComment } | null {
  for (const item of pulls(sim)) {
    const comment = item.pull.reviewComments.find((c) => c.nodeId === key.nodeId || c.id === key.id);
    if (comment) return { item, comment };
  }

  return null;
}

function* pulls(sim: SimRecords): Generator<Pull> {
  for (const repo of sim.repos.values()) {
    for (const item of repo.items.values()) if (item.pull) yield item as Pull;
  }
}

// What `viewer` sees of a thread: the comments sent, and their own pending ones.
export function visibleComments(thread: SimThread, viewer: SimUser): SimReviewComment[] {
  return thread.comments.filter((c) => !c.pending || c.user.login === viewer.login);
}

export function deleteReviewComment(item: Pull, comment: SimReviewComment): void {
  const thread = item.pull.threads.find((t) => t.id === comment.threadId);

  item.pull.reviewComments = item.pull.reviewComments.filter((c) => c.id !== comment.id);
  if (!thread) return;

  thread.comments = thread.comments.filter((c) => c.id !== comment.id);
  if (thread.comments.length === 0) item.pull.threads = item.pull.threads.filter((t) => t.id !== thread.id);
}

export function pendingReviewOf(item: Pull, by: SimUser): SimReview | null {
  return item.pull.reviews.find((r) => r.state === 'PENDING' && r.user.login === by.login) ?? null;
}

// As addPullRequestReview: one pending review per person.
export function startReview(sim: SimRecords, item: Pull, by: SimUser, commitId: string): SimReview {
  if (pendingReviewOf(item, by))
    throw validationFailed([{ resource: 'PullRequestReview', code: 'custom', message: 'User can only have one pending review per pull request' }]);
  if (!sim.repo(item.repo).shas.has(commitId)) throw validationFailed([{ resource: 'PullRequestReview', field: 'commit_id', code: 'invalid' }]);

  const id = sim.id();
  const review: SimReview = { id, nodeId: `PRR_${id}`, user: by, state: 'PENDING', body: '', commitId, submittedAt: null };

  item.pull.reviews.push(review);

  return review;
}

// Sends a pending review: its comments are everyone's from now on.
export function sendReview(sim: SimRecords, item: Pull, review: SimReview, state: Exclude<SimReviewState, 'PENDING' | 'DISMISSED'>, body: string): void {
  const own = item.user.login === review.user.login;

  if (own && state !== 'COMMENTED') {
    const what = state === 'APPROVED' ? 'approve' : 'request changes on';
    throw validationFailed([{ resource: 'PullRequestReview', code: 'custom', message: `Can not ${what} your own pull request` }]);
  }

  review.state = state;
  review.body = body;
  review.submittedAt = sim.now();
  for (const c of item.pull.reviewComments) if (c.reviewId === review.id) c.pending = false;
  sim.touch(item);
}

// Deletes a pending review and what's in it.
export function dropReview(item: Pull, review: SimReview): void {
  if (review.state !== 'PENDING')
    throw validationFailed([{ resource: 'PullRequestReview', code: 'custom', message: 'Can not delete a non-pending pull request review' }]);

  for (const c of item.pull.reviewComments.filter((x) => x.reviewId === review.id)) deleteReviewComment(item, c);
  item.pull.reviews = item.pull.reviews.filter((r) => r.id !== review.id);
}

// A thread on lines is outdated once its file changed since it was
// written (in git mode; without git, never).
export function isOutdated(sim: SimRecords, item: Pull, thread: SimThread): boolean {
  const { git } = sim;
  if (!git || thread.subjectType === 'FILE' || thread.commitId === item.pull.headSha) return false;

  return git.blobSha(item.repo, thread.commitId, thread.path) !== git.blobSha(item.repo, item.pull.headSha, thread.path);
}

// The person's viewed state of each file the pull request changes: one
// that changed since it was marked comes back DISMISSED, as in GitHub.
export function viewedStates(sim: SimRecords, item: Pull, viewer: SimUser): Array<{ path: string; viewerViewedState: 'VIEWED' | 'UNVIEWED' | 'DISMISSED' }> {
  const marked = item.pull.viewed.get(viewer.login) ?? new Map<string, string>();
  const paths = pullPaths(sim, item) ?? [...marked.keys()];
  const head = item.pull.headSha;

  return paths.map((path) => {
    const at = marked.get(path);
    if (!at) return { path, viewerViewedState: 'UNVIEWED' as const };

    const same = at === head || !sim.git || sim.git.blobSha(item.repo, at, path) === sim.git.blobSha(item.repo, head, path);

    return { path, viewerViewedState: same ? ('VIEWED' as const) : ('DISMISSED' as const) };
  });
}

export function setViewed(item: Pull, viewer: SimUser, path: string, viewed: boolean): void {
  const marked = item.pull.viewed.get(viewer.login) ?? new Map<string, string>();

  if (viewed) marked.set(path, item.pull.headSha);
  else marked.delete(path);
  item.pull.viewed.set(viewer.login, marked);
}
