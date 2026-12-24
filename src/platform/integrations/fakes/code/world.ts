import type { ExternalRef, IdentityRef } from '@platform/integrations/contract/common.js';
import type { Check, LineRef, ProjectRef, Review } from '@platform/integrations/contract/code.js';
import type { CiRun } from '@platform/integrations/contract/code-ci.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import type { FakeCode } from '../code.js';

// The people and the CI, around the fake code host (code.ts).
export class FakeCodeWorld {
  private readonly outsiders = new Set<string>();

  constructor(private readonly fake: FakeCode) {}

  // A commit on the branch, and its sha: on its head, or for a new branch
  // on `from`'s (the repo's first branch by default). `files` changes the
  // tree (null takes a file away). A change of that branch moves its head,
  // and its checks start over.
  push(
    project: ProjectRef,
    branch: string,
    files: Record<string, string | null> = {},
    opts: { from?: string; message?: string; author?: IdentityRef } = {},
  ): string {
    const repo = this.fake.branches.get(project.repo) ?? new Map<string, string>();
    const parent = repo.get(branch) ?? (opts.from ? repo.get(opts.from) : repo.values().next().value) ?? null;
    const tree = new Map(parent ? this.fake.commits.get(parent)?.tree : []);
    for (const [path, text] of Object.entries(files)) {
      if (text === null) tree.delete(path);
      else tree.set(path, text);
    }

    const sha = this.fake.addCommit(parent, tree, opts.message ?? `Cambios en ${branch}`, opts.author ?? null);
    repo.set(branch, sha);
    this.fake.branches.set(project.repo, repo);
    for (const change of this.fake.changes.values()) {
      if (change.repo === project.repo && change.branch === branch && change.state === 'open') this.fake.touch(change, () => (change.mergeable = true));
    }

    return sha;
  }

  // An issue of the project: it takes the next number, which changes share.
  issue(): number {
    return this.fake.nextNumber++;
  }

  // On the head, or on `sha`. `log`: what its job printed, for ci.failedChecks.
  setCheck(ref: ExternalRef, name: string, state: Check['state'], url?: string, sha?: string, log?: string): void {
    const change = this.fake.find(ref);
    const head = sha ?? this.fake.headOf(change.repo, change.branch)!;
    const checks = this.fake.checks.get(head) ?? new Map<string, Check>();
    const check: Check = { name, state, ...(url ? { url } : {}) };
    if (log !== undefined) this.logOf(head).set(name, { log, outOfMinutes: false, ...(url ? { url } : {}) });
    if (JSON.stringify(checks.get(name)) === JSON.stringify(check)) return;

    checks.set(name, check);
    this.fake.checks.set(head, checks);
    this.fake.touch(change, () => {});
    this.settle(change);
  }

  // The CI failed the check without running it: the minutes ran out.
  outOfMinutes(ref: ExternalRef, name: string): void {
    const change = this.fake.find(ref);
    const head = this.fake.headOf(change.repo, change.branch)!;
    this.logOf(head).set(name, { log: '', outOfMinutes: true });
    this.setCheck(ref, name, 'failure');
  }

  // A run of the CI on a branch or a tag.
  addRun(project: ProjectRef, refName: string, run: Omit<CiRun, 'id'>): CiRun {
    const byRef = this.fake.ciState.runs.get(project.repo) ?? new Map<string, CiRun[]>();
    const stored = { id: this.fake.newId('run-'), ...run };
    byRef.set(refName, [stored, ...(byRef.get(refName) ?? [])]);
    this.fake.ciState.runs.set(project.repo, byRef);

    return stored;
  }

  // A tag on a commit (the branch's head when given a branch).
  tag(project: ProjectRef, tag: string, at: string): void {
    const sha = this.fake.headOf(project.repo, at) ?? at;
    const tags = this.fake.tags.get(project.repo) ?? new Map<string, string>();
    tags.set(tag, sha);
    this.fake.tags.set(project.repo, tags);
  }

  approve(ref: ExternalRef, by: IdentityRef, body = ''): void {
    this.review(ref, by, 'approved', body);
  }

  requestChanges(ref: ExternalRef, by: IdentityRef, body: string): void {
    this.review(ref, by, 'changes_requested', body);
  }

  // A person's comment, in the conversation or on a line of the head.
  comment(ref: ExternalRef, body: string, author: IdentityRef, line?: LineRef): ExternalRef {
    const spot = line ? { path: line.path, lines: { side: 'head' as const, line: line.line } } : undefined;

    return this.fake.addComment(this.fake.find(ref), body, { author, spot });
  }

  // A conflict with the base, or solving it (null: still working it out).
  setMergeable(ref: ExternalRef, mergeable: boolean | null): void {
    const change = this.fake.find(ref);
    this.fake.touch(change, () => (change.mergeable = mergeable));
  }

  // The change's branch is in another repo.
  setFromFork(ref: ExternalRef, fromFork = true): void {
    const change = this.fake.find(ref);
    this.fake.touch(change, () => (change.fromFork = fromFork));
  }

  mergeByHand(ref: ExternalRef, by: IdentityRef): void {
    this.fake.mergeAs(this.fake.find(ref), by);
  }

  closeByHand(ref: ExternalRef): void {
    const change = this.fake.find(ref);
    this.fake.touch(change, () => {
      change.state = 'closed';
      change.autoMergeBy = null;
    });
  }

  // The comments sent, in the conversation and on the diff, as they were written.
  comments(ref: ExternalRef): { body: string; author: IdentityRef | null; line: LineRef | null }[] {
    return this.fake
      .find(ref)
      .comments.filter((c) => c.pendingOf === null)
      .map((c) => ({ body: c.body, author: c.author, line: c.line }));
  }

  // Changes of a branch, whatever their state.
  changesOf(project: ProjectRef, branch: string): ExternalRef[] {
    return [...this.fake.changes.values()].filter((c) => c.repo === project.repo && c.branch === branch).map((c) => this.fake.refOf(c));
  }

  mergedBy(ref: ExternalRef): IdentityRef | null {
    return this.fake.find(ref).mergedBy;
  }

  // With auto-merge on, the change merges once mergeable and every check of
  // its head passed (there has to be at least one).
  /** @internal */ settle(change: { id: string }): void {
    const stored = this.fake.changes.get(change.id)!;
    if (!stored.autoMergeBy || stored.state !== 'open' || stored.draft || stored.mergeable !== true) return;

    const checks = [...(this.fake.checks.get(this.fake.headOf(stored.repo, stored.branch)!)?.values() ?? [])];
    if (checks.length === 0 || !checks.every((c) => c.state === 'success' || c.state === 'skipped')) return;

    this.fake.mergeAs(stored, stored.autoMergeBy);
  }

  // The next call is refused with the API's limit, out until resetAt (a
  // minute from now by default); the one after goes through.
  rateLimitNext(resetAt = new Date(this.fake.clock.now().getTime() + 60_000)): Date {
    this.fake.failures.failNext('*', new IntegrationError('rate_limited', 'límite de la API', { resetAt }));
    this.fake.limitedUntil = resetAt;

    return resetAt;
  }

  // The repo has no CI: its changes never get checks.
  withoutCi(project: ProjectRef): void {
    this.fake.ciless.add(project.repo);
  }

  // The base's rules ask for this many approvals; 0 takes the rule away.
  requireApprovals(project: ProjectRef, base: string, count: number): void {
    const repo = this.fake.requiredApprovals.get(project.repo) ?? new Map<string, number>();
    repo.set(base, count);
    this.fake.requiredApprovals.set(project.repo, repo);
  }

  // An account without access to any project (unreachable).
  outsider(login: string): void {
    this.outsiders.add(login);
  }

  outsidersOf(logins: string[]): string[] {
    return logins.filter((login) => this.outsiders.has(login));
  }

  private review(ref: ExternalRef, by: IdentityRef, state: Review['state'], body: string): void {
    const change = this.fake.find(ref);
    this.fake.addReview(change, { author: by, state, body, commitSha: this.fake.headOf(change.repo, change.branch)! });
  }

  private logOf(sha: string) {
    const logs = this.fake.ciState.logs.get(sha) ?? new Map();
    this.fake.ciState.logs.set(sha, logs);

    return logs;
  }
}
