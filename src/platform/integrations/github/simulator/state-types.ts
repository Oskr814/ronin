import type { FakeClock } from '@platform/integrations/fakes/common.js';

// The simulated GitHub's state (#501, S3 step 1): users with their tokens,
// repos with branches, issues and pull requests (one number space, as in
// GitHub), comments, reviews, statuses, check runs and auto-merge. The REST
// and GraphQL handlers change it as the token's user; the world methods
// (push, approve, mergeByHand…) play the people and the CI. Timestamps are
// whole seconds, like GitHub's: two writes in the same second share one.

export interface SimUser {
  id: number;
  nodeId: string;
  login: string;
  type: 'User' | 'Bot';
  // read: can see, not write (a 403 on writes).
  // none: has an account and no access to the repos; only its permission says so.
  permission: 'none' | 'read' | 'write';
  // May merge past the base's rules (an admin, an account in a ruleset's
  // bypass list): GitHub's REST merge lets it without asking.
  bypassRules: boolean;
}

export interface SimReaction {
  id: number;
  content: string;
  user: SimUser;
  createdAt: Date;
}

export interface SimComment {
  id: number;
  nodeId: string;
  body: string;
  user: SimUser;
  createdAt: Date;
  updatedAt: Date;
  reactions: SimReaction[];
}

// A comment on the diff, always in a thread: the thread's place is its
// first comment's. A pending one is in its author's pending review, and
// only they see it.
export interface SimReviewComment extends SimComment {
  path: string;
  // null: on the whole file.
  line: number | null;
  startLine: number | null;
  side: 'LEFT' | 'RIGHT';
  commitId: string;
  threadId: number;
  reviewId: number | null;
  pending: boolean;
}

export interface SimThread {
  id: number;
  nodeId: string;
  path: string;
  subjectType: 'LINE' | 'FILE';
  side: 'LEFT' | 'RIGHT';
  // Where it was written, on the commit it was written on.
  line: number | null;
  startLine: number | null;
  commitId: string;
  resolved: boolean;
  comments: SimReviewComment[];
}

export type SimReviewState = 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED' | 'PENDING';

export interface SimReview {
  id: number;
  nodeId: string;
  user: SimUser;
  state: SimReviewState;
  body: string;
  commitId: string;
  // null while it's pending.
  submittedAt: Date | null;
}

export interface SimAutoMerge {
  enabledBy: SimUser;
  mergeMethod: 'MERGE' | 'SQUASH' | 'REBASE';
  enabledAt: Date;
}

export interface SimPull {
  head: string;
  headSha: string;
  base: string;
  draft: boolean;
  merged: boolean;
  mergedAt: Date | null;
  mergedBy: SimUser | null;
  mergeCommitSha: string | null;
  // null: GitHub is still working it out.
  mergeable: boolean | null;
  autoMerge: SimAutoMerge | null;
  reviews: SimReview[];
  // Asked to review it, and not done yet.
  requestedReviewers: SimUser[];
  // Every comment on the diff, oldest first; each is also in its thread.
  reviewComments: SimReviewComment[];
  threads: SimThread[];
  // Who marked which files as viewed, and on what head.
  viewed: Map<string, Map<string, string>>;
}

export interface SimItem {
  repo: string;
  number: number;
  id: number;
  nodeId: string;
  title: string;
  body: string;
  user: SimUser;
  state: 'open' | 'closed';
  stateReason: 'completed' | 'not_planned' | 'reopened' | null;
  labels: string[];
  assignees: SimUser[];
  comments: SimComment[];
  createdAt: Date;
  updatedAt: Date;
  closedAt: Date | null;
  // Set for a pull request.
  pull: SimPull | null;
  // The numbers of its sub-issues, in the order they were attached (#1002).
  subIssues: number[];
}

export type SimStatusState = 'pending' | 'success' | 'failure' | 'error';

export interface SimStatus {
  id: number;
  nodeId: string;
  state: SimStatusState;
  context: string;
  description: string | null;
  targetUrl: string | null;
  creator: SimUser;
  createdAt: Date;
}

export interface SimCheckRun {
  id: number;
  name: string;
  headSha: string;
  status: 'queued' | 'in_progress' | 'completed';
  conclusion: 'success' | 'failure' | 'neutral' | 'skipped' | 'cancelled' | 'timed_out' | null;
  detailsUrl: string | null;
  startedAt: Date;
  completedAt: Date | null;
  // A job of a workflow run: its run and what it printed.
  runId: number | null;
  log: string | null;
}

// A run of GitHub Actions, on a branch or a tag (headBranch).
export interface SimWorkflowRun {
  id: number;
  name: string;
  headSha: string;
  headBranch: string | null;
  event: string;
  status: 'queued' | 'in_progress' | 'completed';
  conclusion: 'success' | 'failure' | null;
  createdAt: Date;
}

export interface SimRelease {
  id: number;
  nodeId: string;
  tagName: string;
  name: string;
  body: string;
  prerelease: boolean;
  author: SimUser;
  createdAt: Date;
  publishedAt: Date;
}

export interface SimProtection {
  requiredApprovals: number;
  requiredChecks: string[];
}

export interface SimRepo {
  id: number;
  nodeId: string;
  fullName: string;
  owner: string;
  name: string;
  defaultBranch: string;
  allowAutoMerge: boolean;
  branches: Map<string, string>;
  items: Map<number, SimItem>;
  nextNumber: number;
  // By commit sha, oldest first.
  statuses: Map<string, SimStatus[]>;
  checkRuns: Map<string, SimCheckRun[]>;
  protection: Map<string, SimProtection>;
  shas: Set<string>;
  // Its GitHub Actions workflows, by path; none: the repo runs no CI.
  workflows: string[];
  runs: SimWorkflowRun[];
  // Each tag with its commit.
  tags: Map<string, string>;
  releases: SimRelease[];
  // Its bare repo, when the simulator keeps the code in git.
  gitDir: string | null;
}

// An HTTP answer the REST handlers throw: GitHub's status and body.
export class SimHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly errors?: unknown[],
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

// A GraphQL error, answered with a 200 like GitHub does.
export class SimGraphqlError extends Error {
  constructor(
    readonly type: string,
    message: string,
    readonly path?: (string | number)[],
  ) {
    super(message);
  }
}

// An answer with data and errors both, as GitHub gives for a query that
// reads several things at once: what wasn't found comes null, with its error.
export class SimPartial {
  constructor(
    readonly data: unknown,
    readonly errors: SimGraphqlError[],
  ) {}
}

// What the next request answers instead of what it asked, once.
export type SimFault =
  // The primary limit: a 403 with nothing left (REST), RATE_LIMITED with a 200 (GraphQL).
  | { kind: 'rate_limit'; resetAt?: Date }
  // The secondary limit: a 403 with Retry-After.
  | { kind: 'secondary_rate_limit'; retryAfter?: number }
  | { kind: 'status'; status: number; message?: string; headers?: Record<string, string> }
  // Never answers (until the server stops): a timeout.
  | { kind: 'hang' }
  // Closes the connection without an answer: a network error.
  | { kind: 'drop' };

export interface SimFaultMatch {
  method?: string;
  path?: string | RegExp;
}

export interface SimRequest {
  method: string;
  path: string;
  login: string | null;
  operation?: string;
}

export interface SimulatorOptions {
  clock?: FakeClock;
  // The primary limit per token and hour, per resource (core, graphql).
  rateLimit?: number;
  // Where the bare repos go: with it, the code lives in git and is served
  // at /git/<owner>/<repo>.git. Without it, shas are made up.
  gitRoot?: string;
  // The check the CI marks on each new head, in git mode; null: none.
  autoCheck?: SimAutoCheck | null;
  // The address the html_url links point at (what a browser opens); https://github.com by default.
  webUrl?: string;
}

export interface SimAutoCheck {
  name: string;
  conclusion: 'success' | 'failure';
}

export function validationFailed(errors: unknown[]): SimHttpError {
  return new SimHttpError(422, 'Validation Failed', errors);
}
