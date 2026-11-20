import type { ChangeState } from '@platform/db/schema.js';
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
import { IntegrationError } from '../contract/errors.js';
import { ChangeLog, Failures, FakeClock, fakeActor, notFound, type Clock, type FakeOptions } from './common.js';

// An in-memory code host that keeps the code role's contract (#501, §10):
// branches, changes, checks per commit, reviews and merges. `world` plays
// the people (push, approve, merge or close by hand) and the CI (checks).

export type FakeCodeOptions = FakeOptions<CodeCapabilities>;

interface StoredComment {
  ref: ExternalRef;
  body: string;
  key: IdempotencyKey | null;
  line: LineRef | null;
  author: IdentityRef | null;
}

interface StoredChange {
  id: string;
  number: number;
  repo: string;
  branch: string;
  base: string;
  title: string;
  body: string;
  state: ChangeState;
  draft: boolean;
  reviews: Review[];
  mergeable: boolean | null;
  autoMergeBy: IdentityRef | null;
  mergedBy: IdentityRef | null;
  author: IdentityRef | null;
  comments: StoredComment[];
  updatedAt: Date;
  seq: number;
}

const DEFAULT_CAPS: CodeCapabilities = { nativeAutoMerge: true, requiredChecks: true, webhooks: true };

export class FakeCode implements CodeIntegration {
  readonly connectionId: string;
  readonly actor: Actor;
  readonly capabilities: Readonly<CodeCapabilities>;
  readonly failures = new Failures();
  readonly world: FakeCodeWorld;
  readonly setAutoMerge?: CodeIntegration['setAutoMerge'];

  /** @internal */ readonly clock: Clock;
  private readonly log = new ChangeLog();
  /** @internal */ readonly changes = new Map<string, StoredChange>();
  // repo → branch → head sha.
  /** @internal */ readonly branches = new Map<string, Map<string, string>>();
  // sha → checks of that commit, by name.
  /** @internal */ readonly checks = new Map<string, Map<string, Check>>();
  private readonly pageSize: number;
  private nextNumber = 1;
  private nextSha = 1;
  // Until when the API's limit is out (world.rateLimitNext).
  /** @internal */ limitedUntil: Date | null = null;
  // repo → base → approvals its rules require (world.requireApprovals).
  /** @internal */ readonly requiredApprovals = new Map<string, Map<string, number>>();
  // The repos without CI (world.withoutCi).
  /** @internal */ readonly ciless = new Set<string>();

  constructor(opts: FakeCodeOptions = {}) {
    this.connectionId = opts.connectionId ?? 'conn-code';
    this.clock = opts.clock ?? new FakeClock();
    this.capabilities = { ...DEFAULT_CAPS, ...opts.capabilities };
    this.actor = fakeActor(opts.actor, { id: 'ronin-app', login: 'ronin[bot]' });
    this.pageSize = opts.pageSize ?? 50;
    this.world = new FakeCodeWorld(this);
    if (this.capabilities.nativeAutoMerge) this.setAutoMerge = (ref, as) => this.doSetAutoMerge(ref, as);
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
      author: this.actor.identity,
      comments: [],
      updatedAt: this.clock.now(),
      seq: this.log.bump(),
    };
    this.changes.set(change.id, change);

    return this.refOf(change);
  }

  async updateChange(ref: ExternalRef, patch: ChangePatch): Promise<void> {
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

    return this.addComment(change, body, key, line ?? null, this.actor.identity);
  }

  async setStatus(ref: ExternalRef, status: ChangeStatus): Promise<void> {
    this.failures.check('setStatus');

    this.world.setCheck(ref, status.name, status.state, status.url);
  }

  async merge(ref: ExternalRef, as: IdentityRef, opts: MergeOptions = {}): Promise<void> {
    this.failures.check('merge');

    const change = this.find(ref);
    this.mustBePerson(as);
    if (change.state === 'merged') return;

    this.mergeAs(change, as, opts.expectedHeadSha);
  }

  private async doSetAutoMerge(ref: ExternalRef, as: IdentityRef | null): Promise<void> {
    this.failures.check('setAutoMerge');

    const change = this.find(ref);
    if (as) this.mustBePerson(as);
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

  private mustBePerson(as: IdentityRef): void {
    if (this.actor.distinctActor && sameIdentity(as, this.actor.identity)) {
      throw new IntegrationError('forbidden', 'mergear es de una persona: no se mergea con la cuenta de la integración');
    }
  }

  /** @internal */ mergeAs(change: StoredChange, as: IdentityRef, expectedHeadSha?: string): void {
    const head = this.headOf(change.repo, change.branch)!;
    if (change.state === 'closed') throw new IntegrationError('conflict', `${change.id} está cerrado`);
    if (change.draft) throw new IntegrationError('conflict', `${change.id} es un borrador`);
    if (change.mergeable === false) throw new IntegrationError('conflict', `${change.id} no se puede mergear`);
    if (expectedHeadSha !== undefined && expectedHeadSha !== head) throw new IntegrationError('conflict', `${change.id} cambió: su head es ${head}`);

    this.touch(change, () => {
      change.state = 'merged';
      change.mergedBy = as;
      change.autoMergeBy = null;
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

  /** @internal */ newSha(): string {
    return `sha${String(this.nextSha++).padStart(7, '0')}`;
  }

  /** @internal */ refOf(change: StoredChange): ExternalRef {
    return { connectionId: this.connectionId, kind: 'change', id: change.id, url: this.urlOf(change) };
  }

  /** @internal */ addComment(change: StoredChange, body: string, key: IdempotencyKey | null, line: LineRef | null, author: IdentityRef | null): ExternalRef {
    const id = `${change.id}/c${change.comments.length + 1}`;
    const ref: ExternalRef = { connectionId: this.connectionId, kind: 'comment', id, url: `${this.urlOf(change)}#c${change.comments.length + 1}` };
    this.touch(change, () => change.comments.push({ ref, body, key, line, author }));

    return ref;
  }

  private urlOf(change: StoredChange): string {
    return `https://code.example.com/${change.repo}/pull/${change.number}`;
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

  private view(change: StoredChange): ExternalChange {
    const headSha = this.headOf(change.repo, change.branch)!;

    return {
      ref: this.refOf(change),
      project: { repo: change.repo },
      key: change.id,
      title: change.title,
      body: change.body,
      branch: change.branch,
      base: change.base,
      headSha,
      state: change.state,
      draft: change.draft,
      checks: [...(this.checks.get(headSha)?.values() ?? [])].map((c) => ({ ...c })),
      reviews: [...latestReviews(change.reviews).values()].map((r) => ({ ...r })),
      reviewDecision: this.reviewDecision(change),
      mergeable: change.state === 'open' ? change.mergeable : null,
      autoMerge: change.autoMergeBy !== null,
      author: change.author,
      url: this.urlOf(change),
      updatedAt: change.updatedAt,
    };
  }
}

// The people and the CI, around the fake code host.
export class FakeCodeWorld {
  constructor(private readonly fake: FakeCode) {}

  // A commit on the branch (creating it), and its sha. A change of that
  // branch moves its head, and its checks start over.
  push(project: ProjectRef, branch: string): string {
    const sha = this.fake.newSha();
    const repo = this.fake.branches.get(project.repo) ?? new Map<string, string>();
    repo.set(branch, sha);
    this.fake.branches.set(project.repo, repo);
    for (const change of this.fake.changes.values()) {
      if (change.repo === project.repo && change.branch === branch && change.state === 'open') this.fake.touch(change, () => (change.mergeable = true));
    }

    return sha;
  }

  setCheck(ref: ExternalRef, name: string, state: Check['state'], url?: string): void {
    const change = this.fake.find(ref);
    const head = this.fake.headOf(change.repo, change.branch)!;
    const checks = this.fake.checks.get(head) ?? new Map<string, Check>();
    const check: Check = { name, state, ...(url ? { url } : {}) };
    if (JSON.stringify(checks.get(name)) === JSON.stringify(check)) return;

    checks.set(name, check);
    this.fake.checks.set(head, checks);
    this.fake.touch(change, () => {});
    this.settle(change);
  }

  approve(ref: ExternalRef, by: IdentityRef, body = ''): void {
    this.review(ref, by, 'approved', body);
  }

  requestChanges(ref: ExternalRef, by: IdentityRef, body: string): void {
    this.review(ref, by, 'changes_requested', body);
  }

  comment(ref: ExternalRef, body: string, author: IdentityRef, line?: LineRef): ExternalRef {
    return this.fake.addComment(this.fake.find(ref), body, null, line ?? null, author);
  }

  // A conflict with the base, or solving it (null: still working it out).
  setMergeable(ref: ExternalRef, mergeable: boolean | null): void {
    const change = this.fake.find(ref);
    this.fake.touch(change, () => (change.mergeable = mergeable));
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

  comments(ref: ExternalRef): { body: string; author: IdentityRef | null; line: LineRef | null }[] {
    return this.fake.find(ref).comments.map((c) => ({ body: c.body, author: c.author, line: c.line }));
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

  // The base's rules ask for this many approvals; 0 takes the rule away.
  // The repo has no CI: its changes never get checks.
  withoutCi(project: ProjectRef): void {
    this.fake.ciless.add(project.repo);
  }

  requireApprovals(project: ProjectRef, base: string, count: number): void {
    const repo = this.fake.requiredApprovals.get(project.repo) ?? new Map<string, number>();
    repo.set(base, count);
    this.fake.requiredApprovals.set(project.repo, repo);
  }

  private review(ref: ExternalRef, by: IdentityRef, state: Review['state'], body: string): void {
    const change = this.fake.find(ref);
    const commitSha = this.fake.headOf(change.repo, change.branch)!;
    this.fake.touch(change, () => change.reviews.push({ author: by, state, body, at: this.fake.clock.now(), commitSha }));
  }
}

// The latest review of each person, by their id.
function latestReviews(reviews: Review[]): Map<string, Review> {
  const latest = new Map<string, Review>();
  for (const review of reviews) latest.set(review.author.id, review);

  return latest;
}
