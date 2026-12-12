import { SimContent } from './state-content.js';
import {
  validationFailed,
  SimGraphqlError,
  SimHttpError,
  type SimAutoMerge,
  type SimCheckRun,
  type SimFault,
  type SimFaultMatch,
  type SimItem,
  type SimPull,
  type SimRepo,
  type SimReview,
  type SimRelease,
  type SimReviewState,
  type SimRun,
  type SimStatus,
  type SimStatusState,
  type SimUser,
} from './state-types.js';

// The simulated GitHub's state (#501, S3 step 1): users with their tokens,
// repos with branches, issues and pull requests (one number space, as in
// GitHub), comments, reviews, statuses, check runs and auto-merge. The REST
// and GraphQL handlers change it as the token's user; the world methods
// (push, approve, mergeByHand…) play the people and the CI. Timestamps are
// whole seconds, like GitHub's: two writes in the same second share one.
// The types and errors are in state-types.ts, the records (users, repos,
// issues and pull requests) in state-records.ts.

export * from './state-types.js';
export { SimRecords } from './state-records.js';
export { SimContent, type SimPullItem, type SimReviewEvent } from './state-content.js';

export class GithubSimulator extends SimContent {
  private readonly faults: { fault: SimFault; match?: SimFaultMatch }[] = [];

  // ── Reviews, checks and merge (the people and the CI) ──

  review(fullName: string, number: number, by: string, state: Exclude<SimReviewState, 'DISMISSED' | 'PENDING'>, body = ''): SimReview {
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

    return this.recordMerge(item, by);
  }

  // A person merges it by hand in GitHub, past any rule.
  mergeByHand(fullName: string, number: number, by: string): void {
    const item = this.pull(fullName, number);
    if (item.state !== 'open') return;

    this.recordMerge(item, this.user(by));
  }

  // A merge commit on the base with the head's tree; the pull request keeps
  // the base it had, for its diff.
  private recordMerge(item: SimItem & { pull: SimPull }, by: SimUser): string {
    const repo = this.repo(item.repo);
    const base = repo.branches.get(item.pull.base) ?? null;
    const sha = this.newSha(repo, `merge-${item.number}`);
    const now = this.now();
    const tree = new Map(repo.commits.get(item.pull.headSha)?.tree ?? []);

    repo.commits.set(sha, { sha, parent: base, tree, message: `Merge pull request #${item.number}`, author: by, at: now });
    repo.branches.set(item.pull.base, sha);
    Object.assign(item.pull, { merged: true, mergedAt: now, mergedBy: by, mergeCommitSha: sha, mergeBase: base, autoMerge: null });
    item.state = 'closed';
    item.closedAt = now;
    this.touch(item);

    return sha;
  }

  // ── Actions and releases (the CI and the people) ──

  // A run of GitHub Actions on a commit, for a branch or a tag; each job
  // also reports its check run, which links to the job. Without a
  // conclusion, it's still running.
  addRun(
    fullName: string,
    input: {
      name: string;
      headSha: string;
      headBranch?: string;
      event?: string;
      conclusion?: SimRun['conclusion'];
      jobs?: Array<{ name: string; log?: string; outOfMinutes?: boolean }>;
    },
  ): SimRun {
    const repo = this.repo(fullName);
    if (!repo.shas.has(input.headSha)) throw new Error(`simulador: no hay un commit ${input.headSha}`);

    const run: SimRun = {
      id: this.id(),
      name: input.name,
      headSha: input.headSha,
      headBranch: input.headBranch ?? '',
      event: input.event ?? 'push',
      status: input.conclusion ? 'completed' : 'in_progress',
      conclusion: input.conclusion ?? null,
      jobs: new Map(),
    };
    repo.runs.push(run);

    for (const job of input.jobs ?? []) {
      const id = this.id();
      run.jobs.set(id, { name: job.name, log: job.log ?? '', outOfMinutes: job.outOfMinutes ?? false });
      this.setCheck(fullName, input.headSha, {
        name: job.name,
        ...(input.conclusion ? { conclusion: input.conclusion } : { status: 'in_progress' as const }),
        detailsUrl: `https://github.com/${fullName}/actions/runs/${run.id}/job/${id}`,
      });
    }

    return run;
  }

  // As POST /actions/runs/{id}/rerun-failed-jobs: the run and its failed
  // checks wait again.
  rerun(repo: SimRepo, run: SimRun): void {
    if (run.status !== 'completed' || run.conclusion === 'success') throw new SimHttpError(403, 'This workflow run cannot be rerun');

    Object.assign(run, { status: 'queued', conclusion: null });
    for (const job of run.jobs.values()) {
      const detailsUrl = repo.checkRuns.get(run.headSha)?.find((c) => c.name === job.name)?.detailsUrl ?? undefined;
      this.setCheck(repo.fullName, run.headSha, { name: job.name, status: 'queued', detailsUrl });
    }
  }

  // A tag pushed on a commit (a branch's head).
  tag(fullName: string, tag: string, ref: string): string {
    const repo = this.repo(fullName);
    const sha = this.shaOf(repo, ref);
    if (!sha) throw new Error(`simulador: no hay un commit ${ref}`);

    repo.tags.set(tag, sha);

    return sha;
  }

  // As POST /releases on a tag already pushed.
  createRelease(repo: SimRepo, input: { tag: string; name?: string; body?: string; prerelease?: boolean }): SimRelease {
    if (repo.releases.some((r) => r.tag === input.tag)) throw validationFailed([{ resource: 'Release', code: 'already_exists', field: 'tag_name' }]);
    if (!repo.tags.has(input.tag)) throw validationFailed([{ resource: 'Release', code: 'invalid', field: 'tag_name' }]);

    const release: SimRelease = {
      id: this.id(),
      tag: input.tag,
      name: input.name ?? input.tag,
      body: input.body ?? '',
      prerelease: input.prerelease ?? false,
      createdAt: this.now(),
    };
    repo.releases.push(release);

    return release;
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
}
