import { createHash } from 'node:crypto';
import { FakeClock } from '@platform/integrations/fakes/common.js';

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
  permission: 'read' | 'write';
}

export interface SimComment {
  id: number;
  nodeId: string;
  body: string;
  user: SimUser;
  createdAt: Date;
  updatedAt: Date;
}

export interface SimReviewComment extends SimComment {
  path: string;
  line: number;
  side: 'LEFT' | 'RIGHT';
  commitId: string;
}

export type SimReviewState = 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED';

export interface SimReview {
  id: number;
  nodeId: string;
  user: SimUser;
  state: SimReviewState;
  body: string;
  commitId: string;
  submittedAt: Date;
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
  reviewComments: SimReviewComment[];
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
}

export function validationFailed(errors: unknown[]): SimHttpError {
  return new SimHttpError(422, 'Validation Failed', errors);
}

export class GithubSimulator {
  readonly clock: FakeClock;
  readonly rateLimit: number;
  readonly repos = new Map<string, SimRepo>();
  readonly requests: SimRequest[] = [];
  private readonly users = new Map<string, SimUser>();
  private readonly tokens = new Map<string, SimUser>();
  private readonly faults: { fault: SimFault; match?: SimFaultMatch }[] = [];
  private nextId = 1000;

  constructor(opts: SimulatorOptions = {}) {
    this.clock = opts.clock ?? new FakeClock();
    this.rateLimit = opts.rateLimit ?? 5000;
  }

  // Now, in whole seconds like GitHub's timestamps.
  now(): Date {
    const ms = this.clock.now().getTime();

    return new Date(ms - (ms % 1000));
  }

  advance(ms: number): void {
    this.clock.advance(ms);
  }

  id(): number {
    this.nextId += 1;

    return this.nextId;
  }

  // ── Users and tokens ──

  addUser(login: string, opts: { token?: string; type?: SimUser['type']; permission?: SimUser['permission'] } = {}): { user: SimUser; token: string } {
    const id = this.id();
    const user: SimUser = { id, nodeId: `U_${id}`, login, type: opts.type ?? 'User', permission: opts.permission ?? 'write' };
    const token = opts.token ?? `ghp_sim_${login.replace(/\W/g, '')}_${id}`;

    this.users.set(login, user);
    this.tokens.set(token, user);

    return { user, token };
  }

  userOfToken(token: string | null): SimUser | null {
    return token ? (this.tokens.get(token) ?? null) : null;
  }

  user(login: string): SimUser {
    const user = this.users.get(login);
    if (!user) throw new Error(`simulador: no hay un usuario ${login}`);

    return user;
  }

  findUser(login: string): SimUser | null {
    return this.users.get(login) ?? null;
  }

  // ── Repos and branches ──

  addRepo(fullName: string, opts: { defaultBranch?: string; allowAutoMerge?: boolean; workflows?: string[] } = {}): SimRepo {
    const [owner = '', name = ''] = fullName.split('/');
    const id = this.id();
    const repo: SimRepo = {
      id,
      nodeId: `R_${id}`,
      fullName,
      owner,
      name,
      defaultBranch: opts.defaultBranch ?? 'main',
      allowAutoMerge: opts.allowAutoMerge ?? true,
      branches: new Map(),
      items: new Map(),
      nextNumber: 1,
      statuses: new Map(),
      checkRuns: new Map(),
      protection: new Map(),
      shas: new Set(),
      workflows: opts.workflows ?? ['.github/workflows/ci.yml'],
    };

    this.repos.set(fullName, repo);
    this.push(fullName, repo.defaultBranch);

    return repo;
  }

  repo(fullName: string): SimRepo {
    const repo = this.repos.get(fullName);
    if (!repo) throw new SimHttpError(404, 'Not Found');

    return repo;
  }

  // A commit on the branch, creating it; open pull requests from it move
  // their head. Returns the new sha.
  push(fullName: string, branch: string): string {
    const repo = this.repo(fullName);
    const sha = this.newSha(repo, branch);

    repo.branches.set(branch, sha);
    for (const item of repo.items.values()) {
      if (item.pull && item.state === 'open' && item.pull.head === branch) {
        item.pull.headSha = sha;
        this.touch(item);
      }
    }

    return sha;
  }

  // Branch rules of the base: approvals and checks required to merge.
  protect(fullName: string, branch: string, protection: Partial<SimProtection>): void {
    this.repo(fullName).protection.set(branch, { requiredApprovals: protection.requiredApprovals ?? 0, requiredChecks: protection.requiredChecks ?? [] });
  }

  private newSha(repo: SimRepo, salt: string): string {
    const sha = createHash('sha1').update(`${repo.fullName}:${salt}:${this.id()}`).digest('hex');
    repo.shas.add(sha);

    return sha;
  }

  // ── Issues and pull requests ──

  item(fullName: string, number: number): SimItem {
    const item = this.repo(fullName).items.get(number);
    if (!item) throw new SimHttpError(404, 'Not Found');

    return item;
  }

  pull(fullName: string, number: number): SimItem & { pull: SimPull } {
    const item = this.item(fullName, number);
    if (!item.pull) throw new SimHttpError(404, 'Not Found');

    return item as SimItem & { pull: SimPull };
  }

  pullsOf(fullName: string, branch: string): SimItem[] {
    return [...this.repo(fullName).items.values()].filter((i) => i.pull?.head === branch);
  }

  itemByNodeId(nodeId: string): SimItem | null {
    for (const repo of this.repos.values()) {
      for (const item of repo.items.values()) if (item.nodeId === nodeId) return item;
    }

    return null;
  }

  touch(item: SimItem): void {
    item.updatedAt = this.now();
  }

  private newItem(fullName: string, by: SimUser, title: string, body: string, pull: SimPull | null): SimItem {
    const repo = this.repo(fullName);
    const id = this.id();
    const number = repo.nextNumber++;
    const now = this.now();
    const item: SimItem = {
      repo: fullName,
      number,
      id,
      nodeId: `${pull ? 'PR' : 'I'}_${id}`,
      title,
      body,
      user: by,
      state: 'open',
      stateReason: null,
      labels: [],
      assignees: [],
      comments: [],
      createdAt: now,
      updatedAt: now,
      closedAt: null,
      pull,
    };

    repo.items.set(number, item);

    return item;
  }

  // A person opens an issue in GitHub.
  createIssue(fullName: string, input: { title: string; body?: string; by?: string; labels?: string[]; assignees?: string[] }): SimItem {
    const by = this.user(input.by ?? this.firstUser());
    const item = this.newItem(fullName, by, input.title, input.body ?? '', null);

    item.labels = [...(input.labels ?? [])];
    item.assignees = (input.assignees ?? []).map((l) => this.user(l));

    return item;
  }

  // As POST /pulls: the head has to exist, and have no other open pull request.
  createPull(fullName: string, by: SimUser, input: { title: string; head: string; base: string; body?: string; draft?: boolean }): SimItem {
    const repo = this.repo(fullName);
    const head = input.head.includes(':') ? input.head.split(':')[1]! : input.head;
    const headSha = repo.branches.get(head);

    if (!input.title) throw validationFailed([{ resource: 'PullRequest', field: 'title', code: 'missing_field' }]);
    if (!headSha) throw validationFailed([{ resource: 'PullRequest', field: 'head', code: 'invalid' }]);
    if (!repo.branches.has(input.base)) throw validationFailed([{ resource: 'PullRequest', field: 'base', code: 'invalid' }]);
    if (this.openPullOf(repo, head)) {
      throw validationFailed([{ resource: 'PullRequest', code: 'custom', message: `A pull request already exists for ${repo.owner}:${head}.` }]);
    }

    const pull: SimPull = {
      head,
      headSha,
      base: input.base,
      draft: input.draft ?? false,
      merged: false,
      mergedAt: null,
      mergedBy: null,
      mergeCommitSha: null,
      mergeable: true,
      autoMerge: null,
      reviews: [],
      reviewComments: [],
    };

    return this.newItem(fullName, by, input.title, input.body ?? '', pull);
  }

  private openPullOf(repo: SimRepo, head: string): SimItem | undefined {
    return [...repo.items.values()].find((i) => i.pull?.head === head && i.state === 'open');
  }

  // A person edits the issue or pull request in GitHub (or the API does).
  // Bumps updated_at only when something changed.
  edit(item: SimItem, patch: { title?: string; body?: string; base?: string }): void {
    let changed = false;

    if (patch.title !== undefined && patch.title !== item.title) {
      item.title = patch.title;
      changed = true;
    }
    if (patch.body !== undefined && patch.body !== item.body) {
      item.body = patch.body;
      changed = true;
    }
    if (patch.base !== undefined && item.pull && patch.base !== item.pull.base) {
      if (!this.repo(item.repo).branches.has(patch.base)) throw validationFailed([{ resource: 'PullRequest', field: 'base', code: 'invalid' }]);

      item.pull.base = patch.base;
      changed = true;
    }

    if (changed) this.touch(item);
  }

  close(item: SimItem, reason: 'completed' | 'not_planned' | null = 'completed'): void {
    if (item.state === 'closed' && (item.pull || item.stateReason === reason)) return;

    item.state = 'closed';
    item.stateReason = item.pull ? null : reason;
    item.closedAt = this.now();
    if (item.pull) item.pull.autoMerge = null;
    this.touch(item);
  }

  reopen(item: SimItem): void {
    if (item.state === 'open') return;
    if (item.pull?.merged) throw validationFailed([{ resource: 'PullRequest', code: 'custom', message: 'Cannot reopen a merged pull request' }]);
    if (item.pull && this.openPullOf(this.repo(item.repo), item.pull.head)) {
      throw validationFailed([{ resource: 'PullRequest', code: 'custom', message: `A pull request already exists for ${item.pull.head}.` }]);
    }

    item.state = 'open';
    item.stateReason = item.pull ? null : 'reopened';
    item.closedAt = null;
    this.touch(item);
  }

  setLabels(item: SimItem, labels: string[]): void {
    const next = [...new Set(labels)];
    if (next.join('\n') === item.labels.join('\n')) return;

    item.labels = next;
    this.touch(item);
  }

  setAssignees(item: SimItem, logins: string[]): void {
    // Like GitHub: logins that can't be assigned are left out without an error.
    const next = [...new Set(logins)].map((l) => this.findUser(l)).filter((u): u is SimUser => u !== null);
    if (next.map((u) => u.login).join('\n') === item.assignees.map((u) => u.login).join('\n')) return;

    item.assignees = next;
    this.touch(item);
  }

  comment(item: SimItem, by: SimUser, body: string): SimComment {
    const id = this.id();
    const now = this.now();
    const comment: SimComment = { id, nodeId: `IC_${id}`, body, user: by, createdAt: now, updatedAt: now };

    item.comments.push(comment);
    this.touch(item);

    return comment;
  }

  // A comment on a line of the diff, on a commit of the pull request.
  reviewComment(
    item: SimItem & { pull: SimPull },
    by: SimUser,
    input: { body: string; path: string; line: number; side?: 'LEFT' | 'RIGHT'; commitId: string },
  ): SimReviewComment {
    if (!this.repo(item.repo).shas.has(input.commitId)) throw validationFailed([{ resource: 'PullRequestReviewComment', field: 'commit_id', code: 'invalid' }]);
    if (!input.path || !(input.line > 0)) throw validationFailed([{ resource: 'PullRequestReviewComment', field: 'line', code: 'invalid' }]);

    const id = this.id();
    const now = this.now();
    const comment: SimReviewComment = {
      id,
      nodeId: `PRRC_${id}`,
      body: input.body,
      user: by,
      createdAt: now,
      updatedAt: now,
      path: input.path,
      line: input.line,
      side: input.side ?? 'RIGHT',
      commitId: input.commitId,
    };

    item.pull.reviewComments.push(comment);
    this.touch(item);

    return comment;
  }

  // ── Reviews, checks and merge (the people and the CI) ──

  review(fullName: string, number: number, by: string, state: Exclude<SimReviewState, 'DISMISSED'>, body = ''): SimReview {
    const item = this.pull(fullName, number);
    const id = this.id();
    const review: SimReview = { id, nodeId: `PRR_${id}`, user: this.user(by), state, body, commitId: item.pull.headSha, submittedAt: this.now() };

    item.pull.reviews.push(review);
    this.touch(item);
    this.settleAutoMerge(fullName);

    return review;
  }

  approve(fullName: string, number: number, by: string): SimReview {
    return this.review(fullName, number, by, 'APPROVED');
  }

  requestChanges(fullName: string, number: number, by: string, body = 'Cambios, por favor'): SimReview {
    return this.review(fullName, number, by, 'CHANGES_REQUESTED', body);
  }

  // The CI reports a check run on a commit (a branch's head when given a branch).
  setCheck(
    fullName: string,
    ref: string,
    check: { name: string; status?: SimCheckRun['status']; conclusion?: SimCheckRun['conclusion']; detailsUrl?: string },
  ): SimCheckRun {
    const repo = this.repo(fullName);
    const sha = this.shaOf(repo, ref);
    if (!sha) throw new Error(`simulador: no hay un commit ${ref}`);

    const runs = (repo.checkRuns.get(sha) ?? []).filter((r) => r.name !== check.name);
    const status = check.status ?? (check.conclusion ? 'completed' : 'queued');
    const now = this.now();
    const run: SimCheckRun = {
      id: this.id(),
      name: check.name,
      headSha: sha,
      status,
      conclusion: status === 'completed' ? (check.conclusion ?? 'success') : null,
      detailsUrl: check.detailsUrl ?? null,
      startedAt: now,
      completedAt: status === 'completed' ? now : null,
    };

    repo.checkRuns.set(sha, [...runs, run]);
    this.settleAutoMerge(fullName);

    return run;
  }

  addStatus(
    fullName: string,
    sha: string,
    by: SimUser,
    input: { state: SimStatusState; context?: string; description?: string; targetUrl?: string },
  ): SimStatus {
    const repo = this.repo(fullName);
    if (!repo.shas.has(sha)) throw new SimHttpError(422, `No commit found for SHA: ${sha}`);

    const id = this.id();
    const status: SimStatus = {
      id,
      nodeId: `SC_${id}`,
      state: input.state,
      context: input.context ?? 'default',
      description: input.description ?? null,
      targetUrl: input.targetUrl ?? null,
      creator: by,
      createdAt: this.now(),
    };

    repo.statuses.set(sha, [...(repo.statuses.get(sha) ?? []), status]);
    this.settleAutoMerge(fullName);

    return status;
  }

  // A branch's head, or the sha itself when the repo has it.
  shaOf(repo: SimRepo, ref: string): string | null {
    return repo.branches.get(ref) ?? (repo.shas.has(ref) ? ref : null);
  }

  // The latest status of each context, newest first (GitHub's combined status).
  latestStatuses(repo: SimRepo, sha: string): SimStatus[] {
    const byContext = new Map<string, SimStatus>();
    for (const s of repo.statuses.get(sha) ?? []) byContext.set(s.context, s);

    return [...byContext.values()].reverse();
  }

  setMergeable(fullName: string, number: number, mergeable: boolean | null): void {
    this.pull(fullName, number).pull.mergeable = mergeable;
    this.settleAutoMerge(fullName);
  }

  // GitHub's reviewDecision: what the reviews say under the base's rules,
  // from each person's latest approval or request for changes. null when
  // the base doesn't require reviews.
  reviewDecision(item: SimItem & { pull: SimPull }): 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null {
    const rules = this.repo(item.repo).protection.get(item.pull.base);
    if (!rules || rules.requiredApprovals === 0) return null;

    const states = [...this.standingReviews(item.pull).values()];
    if (states.includes('CHANGES_REQUESTED')) return 'CHANGES_REQUESTED';

    return states.filter((s) => s === 'APPROVED').length >= rules.requiredApprovals ? 'APPROVED' : 'REVIEW_REQUIRED';
  }

  // Each person's latest review that isn't just a comment.
  private standingReviews(pull: SimPull): Map<string, SimReviewState> {
    const latest = new Map<string, SimReviewState>();
    for (const r of pull.reviews) if (r.state !== 'COMMENTED') latest.set(r.user.login, r.state);

    return latest;
  }

  // Why it can't be merged now, in GitHub's words; null when it can.
  mergeBlocker(item: SimItem & { pull: SimPull }): string | null {
    const { pull } = item;
    const repo = this.repo(item.repo);
    const rules = repo.protection.get(pull.base);

    if (item.state !== 'open') return 'Pull Request is not mergeable';
    if (pull.draft) return 'Pull Request is still a draft';
    if (pull.mergeable === false) return 'Pull Request is not mergeable';
    if (!rules) return null;

    const states = [...this.standingReviews(pull).values()];
    if (states.includes('CHANGES_REQUESTED')) return 'Changes requested by a reviewer with write access.';

    const approvals = states.filter((s) => s === 'APPROVED').length;
    if (approvals < rules.requiredApprovals) return `At least ${rules.requiredApprovals} approving review is required by reviewers with write access.`;

    for (const name of rules.requiredChecks) {
      const status = this.latestStatuses(repo, pull.headSha).find((s) => s.context === name);
      const run = repo.checkRuns.get(pull.headSha)?.find((r) => r.name === name);
      const passed = status?.state === 'success' || (run?.status === 'completed' && ['success', 'neutral', 'skipped'].includes(run.conclusion ?? ''));

      if (!passed) return `Required status check "${name}" is expected.`;
    }

    return null;
  }

  // As PUT /pulls/{n}/merge.
  merge(item: SimItem & { pull: SimPull }, by: SimUser, opts: { sha?: string } = {}): string {
    if (opts.sha && opts.sha !== item.pull.headSha) throw new SimHttpError(409, 'Head branch was modified. Review and try the merge again.');

    const blocker = this.mergeBlocker(item);
    if (blocker) throw new SimHttpError(405, blocker);

    const repo = this.repo(item.repo);
    const sha = this.newSha(repo, `merge-${item.number}`);
    const now = this.now();

    repo.branches.set(item.pull.base, sha);
    Object.assign(item.pull, { merged: true, mergedAt: now, mergedBy: by, mergeCommitSha: sha, autoMerge: null });
    item.state = 'closed';
    item.closedAt = now;
    this.touch(item);

    return sha;
  }

  // A person merges it by hand in GitHub, past any rule.
  mergeByHand(fullName: string, number: number, by: string): void {
    const item = this.pull(fullName, number);
    if (item.state !== 'open') return;

    const repo = this.repo(fullName);
    const sha = this.newSha(repo, `merge-${number}`);
    const now = this.now();

    repo.branches.set(item.pull.base, sha);
    Object.assign(item.pull, { merged: true, mergedAt: now, mergedBy: this.user(by), mergeCommitSha: sha, autoMerge: null });
    item.state = 'closed';
    item.closedAt = now;
    this.touch(item);
  }

  setDraft(item: SimItem & { pull: SimPull }, draft: boolean): void {
    if (item.pull.draft === draft) return;

    item.pull.draft = draft;
    this.touch(item);
    this.settleAutoMerge(item.repo);
  }

  // As enablePullRequestAutoMerge: GitHub refuses it when there's nothing
  // to wait for, since it could be merged right now.
  enableAutoMerge(item: SimItem & { pull: SimPull }, by: SimUser, mergeMethod: SimAutoMerge['mergeMethod'] = 'MERGE'): void {
    if (!this.repo(item.repo).allowAutoMerge) throw new SimGraphqlError('UNPROCESSABLE', 'Auto merge is not allowed for this repository');
    if (item.state !== 'open') throw new SimGraphqlError('UNPROCESSABLE', 'Pull request is closed');
    if (this.mergeBlocker(item) === null) throw new SimGraphqlError('UNPROCESSABLE', 'Pull request is in clean status');

    item.pull.autoMerge = { enabledBy: by, mergeMethod, enabledAt: this.now() };
    this.touch(item);
  }

  disableAutoMerge(item: SimItem & { pull: SimPull }): void {
    if (!item.pull.autoMerge) return;

    item.pull.autoMerge = null;
    this.touch(item);
  }

  // Auto-merge does its merge once nothing blocks it, as whoever enabled it.
  private settleAutoMerge(fullName: string): void {
    for (const item of this.repo(fullName).items.values()) {
      const pull = item.pull;
      if (!pull?.autoMerge || item.state !== 'open') continue;

      if (this.mergeBlocker(item as SimItem & { pull: SimPull }) === null) this.merge(item as SimItem & { pull: SimPull }, pull.autoMerge.enabledBy);
    }
  }

  // ── Faults ──

  // The next request (matching, if given) answers with the fault, once.
  failNext(fault: SimFault, match?: SimFaultMatch): void {
    this.faults.push({ fault, match });
  }

  // The next request hits the primary limit; returns the reset it announces
  // (whole seconds, as x-ratelimit-reset says it).
  rateLimitNext(inMs = 30 * 60_000): Date {
    const resetAt = new Date(this.now().getTime() + inMs);
    this.failNext({ kind: 'rate_limit', resetAt });

    return resetAt;
  }

  takeFault(method: string, path: string): SimFault | null {
    const at = this.faults.findIndex(({ match }) => {
      if (!match) return true;
      if (match.method && match.method.toUpperCase() !== method) return false;
      if (typeof match.path === 'string') return path === match.path;
      if (match.path) return match.path.test(path);

      return true;
    });
    if (at < 0) return null;

    return this.faults.splice(at, 1)[0]!.fault;
  }

  private firstUser(): string {
    const first = this.users.keys().next();
    if (first.done) throw new Error('simulador: no hay usuarios');

    return first.value;
  }
}
