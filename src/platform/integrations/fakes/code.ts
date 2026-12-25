import type { Actor, Cursor, ExternalRef, IdempotencyKey, IdentityRef, Page, QuotaView, WriteAttempt } from '../contract/common.js';
import { sameIdentity } from '../contract/common.js';
import type {
  ChangePatch,
  ChangeStatus,
  Check,
  CodeCapabilities,
  CodeIntegration,
  ExternalChange,
  LineRef,
  MergeOptions,
  OpenChange,
  ProjectRef,
  Review,
  ReviewDecision,
} from '../contract/code.js';
import type { ChangeCommit, ChangedFile, ChangeFiles } from '../contract/code-content.js';
import type { ChangeDiscussion, DiffSpot, DiffThread, PendingReviews, Reactions, ReviewInput, ViewedFiles } from '../contract/code-review.js';
import type { CiJobs, ReleasePublishing } from '../contract/code-ci.js';
import type { ReleasesRead } from '../contract/activity.js';
import { IntegrationError } from '../contract/errors.js';
import { ChangeLog, Failures, FakeClock, fakeActor, notFound, type Clock, type FakeOptions } from './common.js';
import type { FakeCi, StoredChange, StoredComment, StoredCommit } from './code/types.js';
import { FakeCodeWorld } from './code/world.js';
import { changeCommits, changeFiles, changeTexts, commitFiles, compareFiles, fileAt, listChanges, latestReviews, treeAt } from './code/content.js';
import { closeChange, commentAs, commentNumber, commentRef, discussion, reply, resolveThread, review, threadOf } from './code/review.js';
import { FakePendingReviews, FakeReactions, FakeViewedFiles } from './code/person.js';
import { FakeCiJobs, FakeReleases } from './code/ci.js';

export { FakeCodeWorld } from './code/world.js';

// An in-memory code host that keeps the code role's contract (#501, §10):
// branches with their files, changes, checks per commit, the conversation and
// the threads on the diff, reviews (also pending ones), merges, the CI and
// releases. `world` plays the people (push, approve, merge or close by hand)
// and the CI (checks). The parts are in code/: what a change carries (content.ts),
// its conversation (review.ts), what's a person's own (person.ts) and the CI and releases (ci.ts).

export type FakeCodeOptions = FakeOptions<CodeCapabilities>;

const DEFAULT_CAPS: CodeCapabilities = {
  nativeAutoMerge: true,
  requiredChecks: true,
  webhooks: true,
  pendingReview: true,
  viewedFiles: true,
  reactions: true,
  ciJobs: true,
  publishReleases: true,
};

export class FakeCode implements CodeIntegration {
  readonly connectionId: string;
  readonly actor: Actor;
  readonly capabilities: Readonly<CodeCapabilities>;
  readonly failures = new Failures();
  readonly world: FakeCodeWorld;
  readonly setAutoMerge?: CodeIntegration['setAutoMerge'];
  readonly pendingReviews?: PendingReviews;
  readonly viewed?: ViewedFiles;
  readonly reactions?: Reactions;
  readonly ci?: CiJobs;
  readonly releasePublishing?: ReleasePublishing;
  readonly releases?: ReleasesRead;

  /** @internal */ readonly clock: Clock;
  private readonly log = new ChangeLog();
  /** @internal */ readonly changes = new Map<string, StoredChange>();
  // repo → branch → head sha.
  /** @internal */ readonly branches = new Map<string, Map<string, string>>();
  /** @internal */ readonly commits = new Map<string, StoredCommit>();
  // sha → checks of that commit, by name.
  /** @internal */ readonly checks = new Map<string, Map<string, Check>>();
  /** @internal */ readonly ciState: FakeCi = { logs: new Map(), runs: new Map() };
  // repo → tag → sha, and the releases published of them.
  /** @internal */ readonly tags = new Map<string, Map<string, string>>();
  /** @internal */ readonly published = new Map<string, Map<string, { title: string; prerelease: boolean; at: Date; url: string }>>();
  private readonly pageSize: number;
  // Issues and changes share the numbers, as in GitHub (world.issue).
  /** @internal */ nextNumber = 1;
  private nextSha = 1;
  private nextId = 1;
  // Until when the API's limit is out (world.rateLimitNext).
  /** @internal */ limitedUntil: Date | null = null;
  // repo → base → approvals its rules require (world.requireApprovals).
  /** @internal */ readonly requiredApprovals = new Map<string, Map<string, number>>();
  // The repos without CI (world.withoutCi).
  /** @internal */ readonly ciless = new Set<string>();

  readonly unreachable: NonNullable<CodeIntegration['unreachable']> = async (_, logins) => this.world.outsidersOf(logins);

  constructor(opts: FakeCodeOptions = {}) {
    this.connectionId = opts.connectionId ?? 'conn-code';
    this.clock = opts.clock ?? new FakeClock();
    this.capabilities = { ...DEFAULT_CAPS, ...opts.capabilities };
    this.actor = fakeActor(opts.actor, { id: 'ronin-app', login: 'ronin[bot]' });
    this.pageSize = opts.pageSize ?? 50;
    this.world = new FakeCodeWorld(this);
    if (this.capabilities.nativeAutoMerge) this.setAutoMerge = (ref, as) => this.doSetAutoMerge(ref, as);
    if (this.capabilities.pendingReview) this.pendingReviews = new FakePendingReviews(this);
    if (this.capabilities.viewedFiles) this.viewed = new FakeViewedFiles(this);
    if (this.capabilities.reactions) this.reactions = new FakeReactions(this);
    if (this.capabilities.ciJobs) this.ci = new FakeCiJobs(this);
    if (this.capabilities.publishReleases) {
      const releases = new FakeReleases(this);
      this.releasePublishing = releases;
      this.releases = (project, since, opts) => releases.list(project, since, opts?.first);
    }
  }

  async changedSince(project: ProjectRef, cursor: Cursor | null): Promise<Page<ExternalChange>> {
    this.failures.check('changedSince');

    const items = [...this.changes.values()].filter((c) => c.repo === project.repo).map((c) => ({ seq: c.seq, value: () => this.view(c) }));

    return this.log.page(items, cursor, this.pageSize);
  }

  async getChange(ref: ExternalRef): Promise<ExternalChange> {
    this.failures.check('getChange');

    return this.view(this.find(ref));
  }

  async getChanges(refs: ExternalRef[]): Promise<ExternalChange[]> {
    this.failures.check('getChange');

    return refs.map((ref) => this.view(this.find(ref)));
  }

  async openChange(input: OpenChange): Promise<ExternalRef> {
    this.failures.check('openChange');

    const open = [...this.changes.values()].find((c) => c.repo === input.project.repo && c.branch === input.branch && c.state === 'open');
    if (open) return this.refOf(open);

    if (!this.headOf(input.project.repo, input.branch)) throw new IntegrationError('invalid', `la rama ${input.branch} no existe en ${input.project.repo}`);
    if (!this.headOf(input.project.repo, input.base)) throw new IntegrationError('invalid', `la rama base ${input.base} no existe en ${input.project.repo}`);

    const number = this.nextNumber++;
    const change: StoredChange = {
      id: `${input.project.repo}#${number}`,
      number,
      repo: input.project.repo,
      branch: input.branch,
      base: input.base,
      title: input.title,
      body: input.body,
      state: 'open',
      draft: input.draft ?? false,
      reviews: [],
      mergeable: true,
      autoMergeBy: null,
      mergedBy: null,
      mergeCommitSha: null,
      mergedBase: null,
      author: this.actor.identity,
      fromFork: false,
      comments: [],
      threads: [],
      pending: new Map(),
      viewed: new Map(),
      createdAt: this.clock.now(),
      updatedAt: this.clock.now(),
      seq: this.log.bump(),
    };
    this.changes.set(change.id, change);

    return this.refOf(change);
  }

  async updateChange(ref: ExternalRef, patch: ChangePatch, _as?: IdentityRef | null): Promise<void> {
    this.failures.check('updateChange');

    const change = this.find(ref);
    const fields = Object.entries(patch).filter(([, v]) => v !== undefined) as [keyof ChangePatch, string | boolean][];
    if (fields.every(([k, v]) => change[k] === v)) return;

    this.touch(change, () => Object.assign(change, Object.fromEntries(fields)));
  }

  // In memory, looking for the key costs nothing: it always looks.
  async comment(ref: ExternalRef, body: string, key: IdempotencyKey, line?: LineRef, _attempt?: WriteAttempt): Promise<ExternalRef> {
    this.failures.check('comment');

    const change = this.find(ref);
    const existing = change.comments.find((c) => c.key === key);
    if (existing) return existing.ref;

    const spot = line ? { path: line.path, lines: { side: 'head' as const, line: line.line } } : undefined;

    return this.addComment(change, body, { key, author: this.actor.identity, spot });
  }

  async setStatus(ref: ExternalRef, status: ChangeStatus): Promise<void> {
    this.failures.check('setStatus');

    // ronin's own error shows as a failure, as GitHub draws it.
    this.world.setCheck(ref, status.name, status.state === 'error' ? 'failure' : status.state, status.url, status.commitSha);
  }

  // As a person or, with null, as the connection's account. The base's
  // rules (the approvals world.requireApprovals asks for) block it unless
  // opts.overrideRules.
  async merge(ref: ExternalRef, as: IdentityRef | null, opts: MergeOptions = {}): Promise<void> {
    this.failures.check('merge');

    const change = this.find(ref);
    if (as) this.mustBePerson(as, 'mergear');
    if (change.state === 'merged') return;

    const decision = change.state === 'open' ? this.reviewDecision(change) : null;
    if (decision !== null && decision !== 'approved' && !opts.overrideRules) {
      throw new IntegrationError('conflict', `${change.id}: las reglas de la rama ${change.base} todavía no dejan mergearlo`);
    }

    this.mergeAs(change, as ?? this.actor.identity, opts.expectedHeadSha);
  }

  changeRef(project: ProjectRef, number: number): ExternalRef {
    return { connectionId: this.connectionId, kind: 'change', id: `${project.repo}#${number}` };
  }

  private async doSetAutoMerge(ref: ExternalRef, as: IdentityRef | null): Promise<void> {
    this.failures.check('setAutoMerge');

    const change = this.find(ref);
    if (as) this.mustBePerson(as, 'mergear');
    if (change.state !== 'open') throw new IntegrationError('conflict', `${change.id} no está abierto`);
    if ((change.autoMergeBy?.id ?? null) === (as?.id ?? null)) return;

    this.touch(change, () => (change.autoMergeBy = as));
    this.world.settle(change);
  }

  async runsCi(project: ProjectRef): Promise<boolean> {
    return !this.ciless.has(project.repo);
  }

  async quota(): Promise<QuotaView> {
    this.failures.check('quota');

    const until = this.limitedUntil;
    if (until && until > this.clock.now()) return { exhausted: true, used: 1, resetAt: until };

    return { exhausted: false, used: 0, resetAt: null };
  }

  // ── What a change carries (code/content.ts) ──

  readonly listChanges: CodeIntegration['listChanges'] = async (project, filter) => listChanges(this, project, filter);

  readonly changeTexts: CodeIntegration['changeTexts'] = async (project, opts) => changeTexts(this, project, opts);

  async changeFiles(ref: ExternalRef): Promise<ChangeFiles> {
    this.failures.check('changeFiles');

    return changeFiles(this, this.find(ref));
  }

  async changeCommits(ref: ExternalRef): Promise<ChangeCommit[]> {
    this.failures.check('changeCommits');

    return changeCommits(this, this.find(ref));
  }

  async commitFiles(project: ProjectRef, sha: string): Promise<ChangedFile[]> {
    this.failures.check('commitFiles');

    return commitFiles(this, project, sha);
  }

  async compareFiles(project: ProjectRef, from: string, to: string): Promise<ChangedFile[]> {
    this.failures.check('compareFiles');

    return compareFiles(this, project, from, to);
  }

  readonly fileAt: CodeIntegration['fileAt'] = async (project, sha, path) => fileAt(this, project, sha, path);

  readonly treeAt: CodeIntegration['treeAt'] = async (project, sha) => treeAt(this, project, sha);

  // ── Its conversation (code/review.ts) ──

  async discussion(ref: ExternalRef): Promise<ChangeDiscussion> {
    this.failures.check('discussion');

    return discussion(this, this.find(ref));
  }

  async threads(ref: ExternalRef): Promise<DiffThread[]> {
    this.failures.check('discussion');

    return discussion(this, this.find(ref)).threads;
  }

  async threadOf(ref: ExternalRef, comment: ExternalRef): Promise<DiffThread | null> {
    this.failures.check('discussion');

    return threadOf(this, this.find(ref), comment);
  }

  commentRef(project: ProjectRef, number: number): ExternalRef {
    return commentRef(this, project, number);
  }

  commentNumber(comment: ExternalRef): number | null {
    return commentNumber(this, comment);
  }

  async commentAs(ref: ExternalRef, as: IdentityRef, body: string, spot?: DiffSpot): Promise<ExternalRef> {
    this.failures.check('commentAs');

    return commentAs(this, this.find(ref), as, body, spot);
  }

  async reply(ref: ExternalRef, thread: ExternalRef, body: string, as: IdentityRef | null): Promise<ExternalRef> {
    this.failures.check('reply');

    return reply(this, this.find(ref), thread, body, as);
  }

  async resolveThread(ref: ExternalRef, thread: ExternalRef, resolved: boolean, _as: IdentityRef | null): Promise<void> {
    this.failures.check('resolveThread');

    resolveThread(this, this.find(ref), thread, resolved);
  }

  async review(ref: ExternalRef, input: ReviewInput, as: IdentityRef | null): Promise<ExternalRef> {
    this.failures.check('review');

    return review(this, this.find(ref), input, as);
  }

  async closeChange(ref: ExternalRef, _as: IdentityRef | null): Promise<void> {
    this.failures.check('closeChange');

    closeChange(this, this.find(ref));
  }

  // ── Shared by the parts ──

  // Approving, asking for changes and merging are a person's: never with
  // the connection's own account when it's distinct from a person.
  /** @internal */ mustBePerson(as: IdentityRef | null, what: string): void {
    if (as === null || (this.actor.distinctActor && sameIdentity(as, this.actor.identity))) {
      throw new IntegrationError('forbidden', `${what} es de una persona: no se hace con la cuenta de la integración`);
    }
  }

  /** @internal */ mergeAs(change: StoredChange, as: IdentityRef | null, expectedHeadSha?: string): void {
    const head = this.headOf(change.repo, change.branch)!;
    if (change.state === 'closed') throw new IntegrationError('conflict', `${change.id} está cerrado`);
    if (change.draft) throw new IntegrationError('conflict', `${change.id} es un borrador`);
    if (change.mergeable === false) throw new IntegrationError('conflict', `${change.id} no se puede mergear`);
    if (expectedHeadSha !== undefined && expectedHeadSha !== head) throw new IntegrationError('conflict', `${change.id} cambió: su head es ${head}`);

    // A fast-forward: the base takes the head, which is the merge's commit.
    const base = this.headOf(change.repo, change.base) ?? null;
    this.touch(change, () => {
      change.mergedBase = base;
      change.state = 'merged';
      change.mergedBy = as;
      change.autoMergeBy = null;
      change.mergeCommitSha = head;
    });
    this.branches.get(change.repo)!.set(change.base, head);
  }

  /** @internal */ find(ref: ExternalRef): StoredChange {
    const change = ref.connectionId === this.connectionId && ref.kind === 'change' ? this.changes.get(ref.id) : undefined;
    if (!change) throw notFound('el cambio', ref.id);

    return change;
  }

  /** @internal */ touch(change: StoredChange, apply: () => void): void {
    apply();
    change.seq = this.log.bump();
    change.updatedAt = this.clock.now();
  }

  /** @internal */ headOf(repo: string, branch: string): string | undefined {
    return this.branches.get(repo)?.get(branch);
  }

  /** @internal */ addCommit(parent: string | null, tree: Map<string, string>, message: string, author: IdentityRef | null): string {
    const sha = `sha${String(this.nextSha++).padStart(7, '0')}`;
    this.commits.set(sha, { sha, parent, tree, message, author, at: this.clock.now() });

    return sha;
  }

  /** @internal */ addReview(change: StoredChange, review: Omit<Review, 'at'>): ExternalRef {
    const id = this.newId(`${change.id}/r`);
    const ref: ExternalRef = { connectionId: this.connectionId, kind: 'review', id, url: `${this.urlOf(change)}#${id.split('/').at(-1)}` };
    this.touch(change, () => change.reviews.push({ ...review, at: this.clock.now(), ref }));

    return ref;
  }

  /** @internal */ newId(prefix: string): string {
    return `${prefix}${this.nextId++}`;
  }

  /** @internal */ refOf(change: StoredChange): ExternalRef {
    return { connectionId: this.connectionId, kind: 'change', id: change.id, url: this.urlOf(change) };
  }

  /** @internal */ urlOf(change: StoredChange): string {
    return `https://code.example.com/${change.repo}/pull/${change.number}`;
  }

  // A comment in the conversation, or with `spot` on the diff: a new
  // thread, or in `thread`. Pending while `pendingOf` says whose review it's in.
  /** @internal */ addComment(
    change: StoredChange,
    body: string,
    opts: { key?: IdempotencyKey | null; author: IdentityRef | null; spot?: DiffSpot; thread?: string; pendingOf?: string | null },
  ): ExternalRef {
    const id = this.newId(`${change.id}/c`);
    const ref: ExternalRef = { connectionId: this.connectionId, kind: 'comment', id, url: `${this.urlOf(change)}#${id.split('/').at(-1)}` };
    const thread = opts.thread ?? (opts.spot ? this.addThread(change, opts.spot) : null);
    const lines = opts.spot?.lines;
    const comment: StoredComment = {
      ref,
      body,
      key: opts.key ?? null,
      line: lines ? { path: opts.spot!.path, line: lines.line } : null,
      author: opts.author,
      createdAt: this.clock.now(),
      thread,
      pendingOf: opts.pendingOf ?? null,
      reactions: [],
    };
    this.touch(change, () => change.comments.push(comment));

    return ref;
  }

  private addThread(change: StoredChange, spot: DiffSpot): string {
    const id = this.newId(`${change.id}/t`);
    const lines = spot.lines;
    change.threads.push({
      ref: { connectionId: this.connectionId, kind: 'thread', id, url: `${this.urlOf(change)}#${id.split('/').at(-1)}` },
      path: spot.path,
      subject: lines ? 'line' : 'file',
      side: lines?.side ?? 'head',
      line: lines?.line ?? null,
      startLine: lines?.startLine ?? null,
      commitSha: spot.commitSha ?? this.headOf(change.repo, change.branch)!,
      resolved: false,
    });

    return id;
  }

  // Each person's latest approval or request for changes, under the
  // base's rules; null without a rule.
  private reviewDecision(change: StoredChange): ReviewDecision | null {
    const required = this.requiredApprovals.get(change.repo)?.get(change.base) ?? 0;
    if (required === 0) return null;

    const standing = [...latestReviews(change.reviews.filter((r) => r.state !== 'commented')).values()].map((r) => r.state);
    if (standing.includes('changes_requested')) return 'changes_requested';

    return standing.filter((state) => state === 'approved').length >= required ? 'approved' : 'review_required';
  }

  /** @internal */ view(change: StoredChange): ExternalChange {
    const headSha = this.headOf(change.repo, change.branch)!;

    return {
      ref: this.refOf(change),
      project: { repo: change.repo },
      key: change.id,
      number: change.number,
      title: change.title,
      body: change.body,
      branch: change.branch,
      base: change.base,
      headSha,
      state: change.state,
      draft: change.draft,
      checks: [...(this.checks.get(headSha)?.values() ?? [])].map((c) => ({ ...c })),
      reviews: [...latestReviews(change.reviews).values()].map(({ ref: _ref, ...r }) => r),
      reviewDecision: this.reviewDecision(change),
      mergeable: change.state === 'open' ? change.mergeable : null,
      autoMerge: change.autoMergeBy !== null,
      author: change.author,
      fromFork: change.fromFork,
      url: this.urlOf(change),
      createdAt: change.createdAt,
      updatedAt: change.updatedAt,
      changedFiles: changeFiles(this, change).files.length,
    };
  }
}
