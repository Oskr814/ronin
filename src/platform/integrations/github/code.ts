import type { ActorProfile } from '@platform/db/schema.js';
import {
  actorOf,
  sameIdentity,
  type Actor,
  type Cursor,
  type ExternalRef,
  type IdempotencyKey,
  type IdentityRef,
  type Page,
  type QuotaView,
  type WriteAttempt,
} from '../contract/common.js';
import type {
  ChangePatch,
  ChangeStatus,
  CodeCapabilities,
  CodeIntegration,
  ExternalChange,
  LineRef,
  MergeOptions,
  OpenChange,
  ProjectRef,
} from '../contract/code.js';
import { IntegrationError, isIntegrationError } from '../contract/errors.js';
import type { GithubClient } from './client.js';
import {
  checkOf,
  CONVERT_TO_DRAFT,
  decisionOf,
  identityOf,
  MARK_READY,
  PULL_REQUEST_QUERY,
  reviewOf,
  stateOf,
  truncate,
  type PullRequestNode,
  type RestComment,
  type RestPull,
} from './code-nodes.js';
import type { ActivityRead, ChangeActivity, Release } from '../contract/activity.js';
import type { PendingReviews, Reactions, ViewedFiles } from '../contract/code-review.js';
import type { CiJobs, ReleasePublishing } from '../contract/code-ci.js';
import type { GithubCodeCore } from './code/core.js';
import { changeCommits, changeFiles, changeTexts, commitFiles, compareFiles, fileAt, listChanges, treeAt } from './code/content.js';
import { listProjects } from './code/projects.js';
import { defaultBranch, listBranches } from './code/branches.js';
import { requestReview, unreachable } from './code/reach.js';
import {
  closeChange,
  commentAs,
  commentNumber,
  commentRef as refOfComment,
  discussion,
  reply,
  resolveThread,
  review,
  threadOfComment,
  threads,
} from './code/review.js';
import { GithubPendingReviews, GithubReactions, GithubViewedFiles } from './code/person.js';
import { GithubCiJobs, GithubReleases } from './code/ci.js';
import { pullRequestNodes, setAutoMerge } from './code/read.js';
import { merge } from './code/merge.js';
import { repoChangeActivity, repoReleases } from './activity.js';
import { apiQuotaView } from './quota.js';
import {
  commentOnce,
  commentRef,
  decodeCursor,
  encodeCursor,
  FEED_START,
  isFeedPosition,
  markerOf,
  parseKey,
  readFeed,
  repoOf,
  viewerOf,
  withMarker,
  type FeedPosition,
  type Repo,
} from './shared.js';

// The code role on GitHub (#501, S3 step 1, docs/INTEGRATIONS.md §4, §5, §10):
// pull requests are changes, commit statuses and check runs are checks, and
// merging goes with the person's own token, or with the connection's when ronin
// merges what its approval gate let through (code/merge.ts).
//
// Refs: a change is `owner/repo#N`; an issue comment is its GitHub id, a
// line comment `review-comment:<id>` (the two id spaces aren't the same
// thing). A comment's idempotency key rides in a hidden marker at the end of
// its body, and a write looks for it before writing. What the dashboard
// reads and writes of a pull request (#970) is in code/: its files and the
// lists (content.ts), its conversation (review.ts), what's a person's own
// (person.ts), Actions and Releases (ci.ts).

export type GithubMergeMethod = 'merge' | 'squash' | 'rebase';

export interface GithubCodeOptions {
  connectionId: string;
  // The connection's own credential: an installation token, the bot's or the dev's.
  client: GithubClient;
  profile: ActorProfile;
  // The account that client writes as: id is GitHub's numeric user id.
  identity: IdentityRef;
  capabilities?: Partial<CodeCapabilities>;
  // A person's own token, for merging and auto-merge in their name. Throws
  // unauthorized when there's none.
  clientFor: (as: IdentityRef) => Promise<GithubClient>;
  mergeMethod?: GithubMergeMethod;
  // Items per REST page when reading what changed.
  pageSize?: number;
  // Where whether a repo runs CI is kept between processes (runsCi): `read`
  // asks GitHub, null when it can't tell.
  rememberCi?: (repo: string, read: () => Promise<boolean | null>) => Promise<boolean>;
  now?: () => Date;
}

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

const DEFAULT_PAGE_SIZE = 50;
const CI_TTL_MS = 10 * 60_000;

// GitHub's limit for a commit status' description.
const STATUS_DESCRIPTION_MAX = 140;

const REVIEW_COMMENT = 'review-comment:';

// What changedSince keeps between reads: where the repo's issues list
// stopped (shared.ts, FeedPosition).
interface CursorState extends FeedPosition {
  v: 1;
}

export class GithubCode implements CodeIntegration, GithubCodeCore {
  readonly connectionId: string;
  readonly actor: Actor;
  readonly capabilities: Readonly<CodeCapabilities>;
  readonly setAutoMerge?: CodeIntegration['setAutoMerge'];
  readonly pendingReviews?: PendingReviews;
  readonly viewed?: ViewedFiles;
  readonly reactions?: Reactions;
  readonly ci?: CiJobs;
  readonly releasePublishing?: ReleasePublishing;

  /** @internal */ readonly client: GithubClient;
  private readonly clientFor: GithubCodeOptions['clientFor'];
  private readonly mergeMethod: GithubMergeMethod;
  private readonly pageSize: number;
  private readonly now: () => Date;
  // repo → whether it runs CI, and when that was read (runsCi).
  private readonly rememberCi: GithubCodeOptions['rememberCi'];
  private readonly ciRead = new Map<string, { at: number; value: Promise<boolean> }>();

  constructor(opts: GithubCodeOptions) {
    this.connectionId = opts.connectionId;
    this.client = opts.client;
    this.clientFor = opts.clientFor;
    this.actor = actorOf(opts.profile, opts.identity);
    this.capabilities = { ...DEFAULT_CAPS, ...opts.capabilities };
    this.mergeMethod = opts.mergeMethod ?? 'merge';
    this.pageSize = opts.pageSize ?? DEFAULT_PAGE_SIZE;
    this.now = opts.now ?? (() => new Date());
    this.rememberCi = opts.rememberCi;
    if (this.capabilities.nativeAutoMerge) this.setAutoMerge = (ref, as) => this.doSetAutoMerge(ref, as);
    if (this.capabilities.pendingReview) this.pendingReviews = new GithubPendingReviews(this);
    if (this.capabilities.viewedFiles) this.viewed = new GithubViewedFiles(this);
    if (this.capabilities.reactions) this.reactions = new GithubReactions(this);
    if (this.capabilities.ciJobs) this.ci = new GithubCiJobs(this, (ref) => this.getChange(ref));
    if (this.capabilities.publishReleases) this.releasePublishing = new GithubReleases(this);
  }

  // ── What the dashboard reads and writes of a pull request (code/) ──
  readonly listProjects: NonNullable<CodeIntegration['listProjects']> = () => listProjects(this);
  readonly listChanges: CodeIntegration['listChanges'] = (project, filter) => listChanges(this, project, filter);
  readonly defaultBranch: NonNullable<CodeIntegration['defaultBranch']> = (project) => defaultBranch(this, project);
  readonly changeTexts: CodeIntegration['changeTexts'] = (project, opts) => changeTexts(this, project, opts);
  readonly listBranches: NonNullable<CodeIntegration['listBranches']> = (project, filter) => listBranches(this, project, filter);
  readonly unreachable: NonNullable<CodeIntegration['unreachable']> = (project, logins) => unreachable(this, project, logins);
  readonly changeFiles: CodeIntegration['changeFiles'] = (ref) => changeFiles(this, ref);
  readonly changeCommits: CodeIntegration['changeCommits'] = (ref) => changeCommits(this, ref);
  readonly commitFiles: CodeIntegration['commitFiles'] = (project, sha) => commitFiles(this, project, sha);
  readonly compareFiles: CodeIntegration['compareFiles'] = (project, from, to) => compareFiles(this, project, from, to);
  readonly fileAt: CodeIntegration['fileAt'] = (project, sha, path) => fileAt(this, project, sha, path);
  readonly treeAt: CodeIntegration['treeAt'] = (project, sha) => treeAt(this, project, sha);
  readonly discussion: CodeIntegration['discussion'] = (ref) => discussion(this, ref);
  readonly threads: CodeIntegration['threads'] = (ref) => threads(this, ref);
  readonly threadOf: CodeIntegration['threadOf'] = (ref, comment) => threadOfComment(this, ref, comment);
  readonly commentRef: CodeIntegration['commentRef'] = (project, number, onDiff) => refOfComment(this, project, number, onDiff);
  readonly commentNumber: CodeIntegration['commentNumber'] = (comment) => commentNumber(this, comment);
  readonly commentAs: CodeIntegration['commentAs'] = (ref, as, body, spot) => commentAs(this, ref, as, body, spot);
  readonly reply: CodeIntegration['reply'] = (ref, thread, body, as) => reply(this, ref, thread, body, as);
  readonly resolveThread: CodeIntegration['resolveThread'] = (ref, thread, resolved, as) => resolveThread(this, ref, thread, resolved, as);
  readonly review: CodeIntegration['review'] = (ref, input, as) => review(this, ref, input, as);
  readonly closeChange: CodeIntegration['closeChange'] = (ref, as) => closeChange(this, ref, as);
  readonly requestReview = (ref: ExternalRef, logins: string[], as: IdentityRef | null) => requestReview(this, ref, logins, as);

  // With a user's token (a service account, the dev's), the identity is
  // whoever GET /user says. An installation token can't ask that: an app's
  // connection passes its bot's identity to the constructor.
  static async connect(opts: Omit<GithubCodeOptions, 'identity'>): Promise<GithubCode> {
    return new GithubCode({ ...opts, identity: await viewerOf(opts.client) });
  }

  // Through the issues list, which takes `since` (GitHub's pull request
  // lists don't), oldest change first; pull requests and issues share it,
  // and the issues only move the cursor forward.
  async changedSince(project: ProjectRef, cursor: Cursor | null): Promise<Page<ExternalChange>> {
    const repo = repoOf(project.repo);
    const from = cursor === null ? FEED_START : decodeCursor(cursor, isCursorState);

    // Every pull request of a page in one query, not one each (#548). One
    // that isn't there anymore (a transferred repo) has nothing to say.
    let nodes = new Map<number, PullRequestNode>();
    const { items, position, hasMore } = await readFeed(this.client, repo, from, {
      pageSize: this.pageSize,
      preload: async (issues) => {
        nodes = await this.pullRequestNodes(
          repo,
          issues.filter((i) => i.pull_request).map((i) => i.number),
        );
      },
      view: async (issue) => {
        const node = issue.pull_request ? nodes.get(issue.number) : undefined;

        return node ? this.view(repo, node) : null;
      },
    });

    return { items, next: encodeCursor({ v: 1, ...position } satisfies CursorState), hasMore };
  }

  changeRef(project: ProjectRef, number: number): ExternalRef {
    return { connectionId: this.connectionId, kind: 'change', id: `${repoOf(project.repo).fullName}#${number}` };
  }

  async getChange(ref: ExternalRef): Promise<ExternalChange> {
    const { repo, number } = this.parseRef(ref);

    return this.read(repo, number);
  }

  // One query per repo (and per PULLS_PER_QUERY), whatever the number of refs.
  async getChanges(refs: ExternalRef[]): Promise<ExternalChange[]> {
    const parsed = refs.map((ref) => ({ ref, ...this.parseRef(ref) }));
    const byRepo = new Map<string, { repo: Repo; numbers: number[] }>();
    for (const { repo, number } of parsed) {
      const entry = byRepo.get(repo.fullName) ?? { repo, numbers: [] };
      entry.numbers.push(number);
      byRepo.set(repo.fullName, entry);
    }

    const nodes = new Map<string, Map<number, PullRequestNode>>();
    for (const [fullName, { repo, numbers }] of byRepo) nodes.set(fullName, await this.pullRequestNodes(repo, [...new Set(numbers)]));

    return parsed.map(({ ref, repo, number }) => {
      const node = nodes.get(repo.fullName)?.get(number);
      if (!node) throw new IntegrationError('not_found', `GitHub: no hay un pull request ${ref.id}`);

      return this.view(repo, node);
    });
  }

  async openChange(input: OpenChange): Promise<ExternalRef> {
    const repo = repoOf(input.project.repo);
    const existing = await this.openPullOf(repo, input.branch);
    if (existing) return this.refOf(repo, existing.number, existing.html_url);

    try {
      const { data } = await this.client.rest<RestPull>('POST', `/repos/${repo.fullName}/pulls`, {
        title: input.title,
        head: input.branch,
        base: input.base,
        body: input.body,
        draft: input.draft ?? false,
      });

      return this.refOf(repo, data.number, data.html_url);
    } catch (error) {
      // Someone opened it between the look and the write: that one is it.
      if (!isIntegrationError(error, 'conflict')) throw error;

      const raced = await this.openPullOf(repo, input.branch);
      if (!raced) throw error;

      return this.refOf(repo, raced.number, raced.html_url);
    }
  }

  async updateChange(ref: ExternalRef, patch: ChangePatch, as: IdentityRef | null = null): Promise<void> {
    const { repo, number } = this.parseRef(ref);
    const client = await this.clientOf(as);
    const pull = await this.restPull(client, repo, number);
    const fields: Record<string, string> = {};

    if (patch.title !== undefined && patch.title !== pull.title) fields.title = patch.title;
    if (patch.body !== undefined && patch.body !== (pull.body ?? '')) fields.body = patch.body;
    if (patch.base !== undefined && patch.base !== pull.base.ref) fields.base = patch.base;
    if (Object.keys(fields).length > 0) await client.rest('PATCH', `/repos/${repo.fullName}/pulls/${number}`, fields);

    // GitHub's PATCH ignores draft: it changes with its own mutations.
    if (patch.draft !== undefined && patch.draft !== pull.draft) {
      await client.graphql(patch.draft ? CONVERT_TO_DRAFT : MARK_READY, { pullRequestId: pull.node_id });
    }
  }

  async comment(ref: ExternalRef, body: string, key: IdempotencyKey, line?: LineRef, attempt: WriteAttempt = {}): Promise<ExternalRef> {
    const { repo, number } = this.parseRef(ref);
    const base = `/repos/${repo.fullName}`;

    if (line) {
      const marker = markerOf(key);
      // On the first try there's nothing to find: a long review is several pages.
      const existing = attempt.firstTry
        ? undefined
        : (await this.client.paginate<RestComment>(`${base}/pulls/${number}/comments`)).find((c) => c.body?.includes(marker));
      if (existing) return this.lineCommentRef(`${REVIEW_COMMENT}${existing.id}`, existing.html_url);

      const pull = await this.restPull(this.client, repo, number);
      const { data } = await this.client.rest<RestComment>('POST', `${base}/pulls/${number}/comments`, {
        body: withMarker(body, marker),
        commit_id: pull.head.sha,
        path: line.path,
        line: line.line,
        side: 'RIGHT',
      });

      return this.lineCommentRef(`${REVIEW_COMMENT}${data.id}`, data.html_url);
    }

    return commentRef(this.connectionId, await commentOnce(this.client, repo, number, body, key, attempt));
  }

  async setStatus(ref: ExternalRef, status: ChangeStatus): Promise<void> {
    const { repo, number } = this.parseRef(ref);
    const sha = status.commitSha ?? (await this.restPull(this.client, repo, number)).head.sha;

    await this.client.rest('POST', `/repos/${repo.fullName}/statuses/${sha}`, {
      state: status.state,
      context: status.name,
      ...(status.description !== undefined ? { description: truncate(status.description, STATUS_DESCRIPTION_MAX) } : {}),
      ...(status.url !== undefined ? { target_url: status.url } : {}),
    });
  }

  // As a person or as the connection, and blocked by the base's rules
  // unless asked to skip them (code/merge.ts).
  async merge(ref: ExternalRef, as: IdentityRef | null, opts: MergeOptions = {}): Promise<void> {
    return merge(this, this.mergeMethod, ref, as, opts);
  }

  // Turning it on goes as the person, who GitHub then merges as; turning it
  // off, with the connection's own token (code/auto-merge.ts).
  private async doSetAutoMerge(ref: ExternalRef, as: IdentityRef | null): Promise<void> {
    const { repo, number } = this.parseRef(ref);
    if (as) this.mustBePerson(as, 'mergear');

    const client = await this.clientOf(as);

    await setAutoMerge(client, ref, await this.pullRequestNode(client, repo, number), as, this.mergeMethod);
  }

  // The API calls the connection's token has left (#508), from its
  // client's last answers; before the first one, GET /rate_limit, which
  // doesn't spend any. A repo's Actions minutes aren't the connection's:
  // they stay per repo in the quota registry (quota.ts).
  async quota(): Promise<QuotaView> {
    if (this.client.rateLimits().length === 0) await this.client.rest('GET', '/rate_limit');

    return apiQuotaView(this.client.rateLimits(), this.now());
  }

  // A repo runs CI when it has a GitHub Actions workflow. Read again at
  // most every 10 minutes, here and, with `rememberCi`, across processes;
  // unreadable, it does: better to wait for checks than to go on without
  // the CI a repo has.
  // What its pull requests went through, and its releases, for Métricas (#839).
  async activity(project: ProjectRef, cursor: Cursor | null, opts: ActivityRead): Promise<Page<ChangeActivity>> {
    return repoChangeActivity(this.client, repoOf(project.repo), cursor, opts);
  }

  async releases(project: ProjectRef, since: Date, opts: { first?: number } = {}): Promise<Release[]> {
    return repoReleases(this.client, repoOf(project.repo), since, opts.first);
  }

  async runsCi(project: ProjectRef): Promise<boolean> {
    const known = this.ciRead.get(project.repo);
    if (known && this.now().getTime() - known.at < CI_TTL_MS) return known.value;
    const read = () =>
      this.client
        .rest<{ total_count?: unknown }>('GET', `/repos/${repoOf(project.repo).fullName}/actions/workflows?per_page=1`)
        .then(({ data }) => (typeof data.total_count === 'number' ? data.total_count > 0 : null))
        .catch(() => null);
    const value = this.rememberCi ? this.rememberCi(project.repo, read) : read().then((runs) => runs ?? true);
    this.ciRead.set(project.repo, { at: this.now().getTime(), value });
    return value;
  }

  // Approving, asking for changes and merging are a person's: never with
  // the connection's own account when it's distinct from a person.
  /** @internal */ mustBePerson(as: IdentityRef | null, what: string): void {
    if (as === null || (this.actor.distinctActor && sameIdentity(as, this.actor.identity))) {
      throw new IntegrationError('forbidden', `${what} es de una persona: no se hace con la cuenta de la integración`);
    }
  }

  /** @internal */ async clientOf(as: IdentityRef | null): Promise<GithubClient> {
    return as ? this.clientFor(as) : this.client;
  }

  private async read(repo: Repo, number: number): Promise<ExternalChange> {
    return this.view(repo, await this.pullRequestNode(this.client, repo, number));
  }

  private async pullRequestNode(client: GithubClient, repo: Repo, number: number): Promise<PullRequestNode> {
    const data = await client.graphql<{ repository: { pullRequest: PullRequestNode | null } | null }>(PULL_REQUEST_QUERY, {
      owner: repo.owner,
      name: repo.name,
      number,
    });
    const node = data?.repository?.pullRequest;
    if (!node) throw new IntegrationError('not_found', `GitHub: no hay un pull request ${repo.fullName}#${number}`);

    return node;
  }

  private async pullRequestNodes(repo: Repo, numbers: number[]): Promise<Map<number, PullRequestNode>> {
    return pullRequestNodes(this.client, repo, numbers);
  }

  /** @internal */ async restPull(client: GithubClient, repo: Repo, number: number): Promise<RestPull> {
    return (await client.rest<RestPull>('GET', `/repos/${repo.fullName}/pulls/${number}`)).data;
  }

  private async openPullOf(repo: Repo, branch: string): Promise<RestPull | null> {
    const head = encodeURIComponent(`${repo.owner}:${branch}`);
    const { data } = await this.client.rest<RestPull[]>('GET', `/repos/${repo.fullName}/pulls?head=${head}&state=open&per_page=1`);

    return data[0] ?? null;
  }

  /** @internal */ view(repo: Repo, node: PullRequestNode): ExternalChange {
    const ref = this.refOf(repo, node.number, node.url);
    const commit = node.commits.nodes[0]?.commit;

    return {
      ref,
      project: { repo: repo.fullName },
      key: ref.id,
      number: node.number,
      title: node.title,
      body: node.body,
      branch: node.headRefName,
      base: node.baseRefName,
      headSha: node.headRefOid,
      state: stateOf(node.state),
      draft: node.isDraft,
      // The rollup of the last commit; if the head moved since, it isn't the head's.
      checks: commit && commit.oid === node.headRefOid ? (commit.statusCheckRollup?.contexts.nodes ?? []).map(checkOf) : [],
      reviews: node.latestReviews.nodes.flatMap(reviewOf),
      reviewDecision: decisionOf(node.reviewDecision),
      mergeable: node.state !== 'OPEN' || node.mergeable === 'UNKNOWN' ? null : node.mergeable === 'MERGEABLE',
      autoMerge: node.autoMergeRequest !== null,
      author: identityOf(node.author),
      fromFork: node.isCrossRepository === true,
      url: node.url,
      createdAt: new Date(node.createdAt),
      updatedAt: new Date(node.updatedAt),
      changedFiles: node.changedFiles,
    };
  }

  private refOf(repo: Repo, number: number, url: string): ExternalRef {
    return { connectionId: this.connectionId, kind: 'change', id: `${repo.fullName}#${number}`, url };
  }

  private lineCommentRef(id: string, url: string): ExternalRef {
    return commentRef(this.connectionId, { id, url });
  }

  /** @internal */ parseRef(ref: ExternalRef): { repo: Repo; number: number } {
    const key = ref.connectionId === this.connectionId && ref.kind === 'change' ? parseKey(ref.id) : null;
    if (!key) throw new IntegrationError('not_found', `GitHub: ${ref.kind} ${ref.id} no es un pull request de la conexión ${this.connectionId}`);

    return key;
  }
}

function isCursorState(state: unknown): state is CursorState {
  return isFeedPosition(state) && (state as Partial<CursorState>).v === 1;
}
