import { mergeableInGit, mergeInGit, type SimMergeMethod } from './merge-git.js';
import { SimRecords } from './state-records.js';
import {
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
  type SimReviewState,
  type SimStatus,
  type SimStatusState,
  type SimUser,
  type SimWorkflowRun,
} from './state-types.js';
import { sendReview } from './threads.js';
import { WEB } from './web-url.js';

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

export type { SimMergeMethod } from './merge-git.js';

const METHODS: Record<SimAutoMerge['mergeMethod'], SimMergeMethod> = { MERGE: 'merge', SQUASH: 'squash', REBASE: 'rebase' };

// GitHub's message for the commit its merge button makes.
function mergeMessage(item: SimItem, owner: string, method: SimMergeMethod): string {
  if (method === 'merge') return `Merge pull request #${item.number} from ${owner}/${item.pull!.head}\n\n${item.title}`;

  return `${item.title} (#${item.number})`;
}

export class GithubSimulator extends SimRecords {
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

  // A pending review sent (sendReview, threads.ts), and auto-merge settled.
  submitReview(item: SimItem & { pull: SimPull }, review: SimReview, state: Exclude<SimReviewState, 'PENDING' | 'DISMISSED'>, body: string): void {
    sendReview(this, item, review, state, body);
    this.settleAutoMerge(item.repo);
  }

  // The CI reports a check run on a commit (a branch's head when given a
  // branch). A job of a workflow run (runId) links to it, with its log.
  setCheck(
    fullName: string,
    ref: string,
    check: {
      name: string;
      status?: SimCheckRun['status'];
      conclusion?: SimCheckRun['conclusion'];
      detailsUrl?: string;
      runId?: number;
      log?: string;
    },
  ): SimCheckRun {
    const repo = this.repo(fullName);
    const sha = this.shaOf(repo, ref);
    if (!sha) throw new Error(`simulador: no hay un commit ${ref}`);

    const runs = (repo.checkRuns.get(sha) ?? []).filter((r) => r.name !== check.name);
    const status = check.status ?? (check.conclusion ? 'completed' : 'queued');
    const now = this.now();
    const id = this.id();
    const jobUrl = check.runId ? `${WEB}/${fullName}/actions/runs/${check.runId}/job/${id}` : null;
    const run: SimCheckRun = {
      id,
      name: check.name,
      headSha: sha,
      status,
      conclusion: status === 'completed' ? (check.conclusion ?? 'success') : null,
      detailsUrl: check.detailsUrl ?? jobUrl,
      startedAt: now,
      completedAt: status === 'completed' ? now : null,
      runId: check.runId ?? null,
      log: check.log ?? null,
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

  // In git mode, the CI marks the autoCheck on each new head.
  protected override pushed(fullName: string, sha: string): void {
    if (this.autoCheck) this.setCheck(fullName, sha, { name: this.autoCheck.name, conclusion: this.autoCheck.conclusion });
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

  // Whether an open pull request merges cleanly. In git mode, what git says
  // of its head on the base as it is now (#1018), unless setMergeable said
  // otherwise; without git, what setMergeable left.
  mergeableOf(item: SimItem & { pull: SimPull }): boolean | null {
    const { pull } = item;
    if (!this.git || item.state !== 'open' || pull.mergeable !== true) return pull.mergeable;

    return mergeableInGit(this.git, item.repo, pull.base, pull.headSha);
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
    for (const r of pull.reviews) if (r.state !== 'COMMENTED' && r.state !== 'PENDING') latest.set(r.user.login, r.state);

    return latest;
  }

  // Why it can't be merged now, in GitHub's words; null when it can. One
  // who may bypass the rules (`as`) is held back only by the pull request itself.
  mergeBlocker(item: SimItem & { pull: SimPull }, as?: SimUser): string | null {
    const { pull } = item;
    const repo = this.repo(item.repo);
    const rules = repo.protection.get(pull.base);

    if (item.state !== 'open') return 'Pull Request is not mergeable';
    if (pull.draft) return 'Pull Request is still a draft';
    if (this.mergeableOf(item) === false) return 'Pull Request is not mergeable';
    if (!rules || as?.bypassRules) return null;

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
  merge(item: SimItem & { pull: SimPull }, by: SimUser, opts: { sha?: string; method?: SimMergeMethod } = {}): string {
    if (opts.sha && opts.sha !== item.pull.headSha) throw new SimHttpError(409, 'Head branch was modified. Review and try the merge again.');

    const blocker = this.mergeBlocker(item, by);
    if (blocker) throw new SimHttpError(405, blocker);

    return this.land(item, by, opts.method ?? 'merge');
  }

  // A person merges it by hand in GitHub, past any rule.
  mergeByHand(fullName: string, number: number, by: string): void {
    const item = this.pull(fullName, number);
    if (item.state !== 'open') return;

    this.land(item, this.user(by), 'merge');
  }

  // The merge commit on the base (in git mode, a real one), and the pull
  // request closed as merged. In git mode the base moves last, once it's
  // closed: the CI's check on the new base can set off other auto-merges.
  private land(item: SimItem & { pull: SimPull }, by: SimUser, method: SimMergeMethod): string {
    const repo = this.repo(item.repo);
    const sha = this.git
      ? mergeInGit(this.git, item.repo, item.pull.base, item.pull.headSha, method, mergeMessage(item, repo.owner, method))
      : this.newSha(repo, `merge-${item.number}`);
    const now = this.now();

    if (!this.git) repo.branches.set(item.pull.base, sha);
    Object.assign(item.pull, { merged: true, mergedAt: now, mergedBy: by, mergeCommitSha: sha, autoMerge: null });
    item.state = 'closed';
    item.closedAt = now;
    this.touch(item);
    if (item.pull.base === repo.defaultBranch) this.closeLinkedIssues(item);
    this.syncRefs(item.repo);

    return sha;
  }

  // As GitHub does when a pull request lands on the default branch: the
  // issues its description closes («Closes #1», «Fixes #2», «Resolves #3»).
  private closeLinkedIssues(item: SimItem): void {
    const repo = this.repo(item.repo);

    for (const [, number] of item.body.matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)\b/gi)) {
      const issue = repo.items.get(Number(number));
      if (issue && !issue.pull && issue.state === 'open') this.close(issue, 'completed');
    }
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

      if (this.mergeBlocker(item as SimItem & { pull: SimPull }) !== null) continue;

      try {
        this.merge(item as SimItem & { pull: SimPull }, pull.autoMerge.enabledBy, { method: METHODS[pull.autoMerge.mergeMethod] });
      } catch (error) {
        // In conflict with its base: it waits, as in GitHub.
        if (!(error instanceof SimHttpError && error.status === 405)) throw error;
      }
    }
  }

  // ── Actions, tags and releases (the CI and the people) ──

  // A job of a workflow run on the commit fails, printing `log`.
  failJob(fullName: string, sha: string, name: string, log: string): SimCheckRun {
    const run = this.addRun(fullName, { name: 'CI', state: 'failure', event: 'pull_request', headSha: sha });

    return this.setCheck(fullName, sha, { name, conclusion: 'failure', runId: run.id, log });
  }

  // A workflow run on a branch or a tag (refName), by default the branch whose head it is.
  addRun(fullName: string, input: { name: string; state: 'success' | 'failure'; event: string; headSha: string; refName?: string }): SimWorkflowRun {
    const repo = this.repo(fullName);
    const branch = [...repo.branches].find(([, sha]) => sha === input.headSha)?.[0] ?? null;
    const run: SimWorkflowRun = {
      id: this.id(),
      name: input.name,
      headSha: input.headSha,
      headBranch: input.refName ?? branch,
      event: input.event,
      status: 'completed',
      conclusion: input.state,
      createdAt: this.now(),
    };

    repo.runs.push(run);

    return run;
  }

  // As rerun-failed-jobs: the run and its failed jobs are queued again.
  rerunFailedJobs(fullName: string, runId: number): void {
    const repo = this.repo(fullName);
    const run = repo.runs.find((r) => r.id === runId);
    if (!run) throw new SimHttpError(404, 'Not Found');
    if (run.status !== 'completed') throw new SimHttpError(403, 'This workflow is already running');

    Object.assign(run, { status: 'queued', conclusion: null });
    for (const job of repo.checkRuns.get(run.headSha) ?? []) {
      if (job.runId === runId && job.conclusion !== 'success') Object.assign(job, { status: 'queued', conclusion: null, completedAt: null });
    }
    this.settleAutoMerge(fullName);
  }

  // A tag on a branch's head (or a commit); in git mode, in the bare repo too.
  tag(fullName: string, name: string, ref: string): string {
    const repo = this.repo(fullName);
    const sha = this.shaOf(repo, ref);
    if (!sha) throw new Error(`simulador: no hay un commit ${ref}`);

    this.git?.tag(fullName, name, sha);
    repo.tags.set(name, sha);

    return sha;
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
