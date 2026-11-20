import type { ActorProfile, ChangeState } from '@platform/db/schema.js';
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
import { IntegrationError, isIntegrationError } from '../contract/errors.js';
import type { GithubClient } from './client.js';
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
// merging goes with the person's own token, never with the connection's.
//
// Refs: a change is `owner/repo#N`; an issue comment is its GitHub id, a
// line comment `review-comment:<id>` (the two id spaces aren't the same
// thing). A comment's idempotency key rides in a hidden marker at the end of
// its body, and a write looks for it before writing.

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

const DEFAULT_CAPS: CodeCapabilities = { nativeAutoMerge: true, requiredChecks: true, webhooks: true };

const DEFAULT_PAGE_SIZE = 50;

const CI_TTL_MS = 10 * 60_000;

// GitHub's limit for a commit status' description.
const STATUS_DESCRIPTION_MAX = 140;

const REVIEW_COMMENT = 'review-comment:';

const AUTHOR = `login ... on User { databaseId } ... on Bot { databaseId } ... on Mannequin { databaseId }`;

// What ronin reads of a pull request, in one read or in many at once.
const PULL_REQUEST_FIELDS = `id number title body url state isDraft headRefName headRefOid baseRefName mergeable reviewDecision updatedAt
  author { ${AUTHOR} }
  autoMergeRequest { enabledBy { ${AUTHOR} } }
  latestReviews(first: 100) { nodes { author { ${AUTHOR} } state body submittedAt commit { oid } } }
  commits(last: 1) {
    nodes {
      commit {
        oid
        statusCheckRollup {
          contexts(first: 100) {
            nodes {
              __typename
              ... on CheckRun { name status conclusion detailsUrl }
              ... on StatusContext { context state targetUrl }
            }
          }
        }
      }
    }
  }`;

const PULL_REQUEST_QUERY = `query PullRequest($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) { ${PULL_REQUEST_FIELDS} }
  }
}`;

// Several pull requests of a repo in one query (#548), an alias each: pK
// is the number in $nK. The numbers go as variables, never in the text.
function pullRequestsQuery(count: number): string {
  const vars = Array.from({ length: count }, (_, i) => `, $n${i}: Int!`).join('');
  const fields = Array.from({ length: count }, (_, i) => `p${i}: pullRequest(number: $n${i}) { ${PULL_REQUEST_FIELDS} }`).join('\n    ');

  return `query PullRequestsByNumber($owner: String!, $name: String!${vars}) {
  repository(owner: $owner, name: $name) {
    ${fields}
  }
}`;
}

// How many pull requests go in one query: a page of changedSince, or the
// open changes of a work.
const PULLS_PER_QUERY = 50;

const pullRequestMutation = (name: string, field: string, extra = '') =>
  `mutation ${name}($pullRequestId: ID!${extra ? `, ${extra}` : ''}) {
  ${field}(input: { pullRequestId: $pullRequestId${extra ? ', mergeMethod: $mergeMethod' : ''} }) { pullRequest { id } }
}`;

const CONVERT_TO_DRAFT = pullRequestMutation('ConvertPullRequestToDraft', 'convertPullRequestToDraft');
const MARK_READY = pullRequestMutation('MarkPullRequestReadyForReview', 'markPullRequestReadyForReview');
const ENABLE_AUTO_MERGE = pullRequestMutation('EnablePullRequestAutoMerge', 'enablePullRequestAutoMerge', '$mergeMethod: PullRequestMergeMethod');
const DISABLE_AUTO_MERGE = pullRequestMutation('DisablePullRequestAutoMerge', 'disablePullRequestAutoMerge');

interface ActorNode {
  login: string;
  databaseId?: number;
}

interface PullRequestNode {
  id: string;
  number: number;
  title: string;
  body: string;
  url: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  isDraft: boolean;
  headRefName: string;
  headRefOid: string;
  baseRefName: string;
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;
  updatedAt: string;
  author: ActorNode | null;
  autoMergeRequest: { enabledBy: ActorNode | null } | null;
  latestReviews: { nodes: { author: ActorNode | null; state: string; body: string; submittedAt: string | null; commit: { oid: string } | null }[] };
  commits: { nodes: { commit: { oid: string; statusCheckRollup: { contexts: { nodes: RollupContext[] } } | null } }[] };
}

type RollupContext =
  | { __typename: 'CheckRun'; name: string; status: string; conclusion: string | null; detailsUrl: string | null }
  | { __typename: 'StatusContext'; context: string; state: string; targetUrl: string | null };

interface RestPull {
  number: number;
  node_id: string;
  title: string;
  body: string | null;
  state: 'open' | 'closed';
  draft: boolean;
  merged?: boolean;
  html_url: string;
  head: { ref: string; sha: string };
  base: { ref: string };
}

interface RestComment {
  id: number;
  body: string | null;
  html_url: string;
}

// What changedSince keeps between reads: where the repo's issues list
// stopped (shared.ts, FeedPosition).
interface CursorState extends FeedPosition {
  v: 1;
}

export class GithubCode implements CodeIntegration {
  readonly connectionId: string;
  readonly actor: Actor;
  readonly capabilities: Readonly<CodeCapabilities>;
  readonly setAutoMerge?: CodeIntegration['setAutoMerge'];

  private readonly client: GithubClient;
  private readonly clientFor: GithubCodeOptions['clientFor'];
  private readonly mergeMethod: GithubMergeMethod;
  private readonly pageSize: number;
  private readonly now: () => Date;
  // repo → whether it runs CI, and when that was read (runsCi).
  private readonly rememberCi: GithubCodeOptions['rememberCi'];
  private readonly ci = new Map<string, { at: number; value: Promise<boolean> }>();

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
  }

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

  async updateChange(ref: ExternalRef, patch: ChangePatch): Promise<void> {
    const { repo, number } = this.parseRef(ref);
    const pull = await this.restPull(this.client, repo, number);
    const fields: Record<string, string> = {};

    if (patch.title !== undefined && patch.title !== pull.title) fields.title = patch.title;
    if (patch.body !== undefined && patch.body !== (pull.body ?? '')) fields.body = patch.body;
    if (patch.base !== undefined && patch.base !== pull.base.ref) fields.base = patch.base;
    if (Object.keys(fields).length > 0) await this.client.rest('PATCH', `/repos/${repo.fullName}/pulls/${number}`, fields);

    // GitHub's PATCH ignores draft: it changes with its own mutations.
    if (patch.draft !== undefined && patch.draft !== pull.draft) {
      await this.client.graphql(patch.draft ? CONVERT_TO_DRAFT : MARK_READY, { pullRequestId: pull.node_id });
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
      if (existing) return this.commentRef(`${REVIEW_COMMENT}${existing.id}`, existing.html_url);

      const pull = await this.restPull(this.client, repo, number);
      const { data } = await this.client.rest<RestComment>('POST', `${base}/pulls/${number}/comments`, {
        body: withMarker(body, marker),
        commit_id: pull.head.sha,
        path: line.path,
        line: line.line,
        side: 'RIGHT',
      });

      return this.commentRef(`${REVIEW_COMMENT}${data.id}`, data.html_url);
    }

    return commentRef(this.connectionId, await commentOnce(this.client, repo, number, body, key, attempt));
  }

  async setStatus(ref: ExternalRef, status: ChangeStatus): Promise<void> {
    const { repo, number } = this.parseRef(ref);
    const pull = await this.restPull(this.client, repo, number);

    await this.client.rest('POST', `/repos/${repo.fullName}/statuses/${pull.head.sha}`, {
      state: status.state,
      context: status.name,
      ...(status.description !== undefined ? { description: truncate(status.description, STATUS_DESCRIPTION_MAX) } : {}),
      ...(status.url !== undefined ? { target_url: status.url } : {}),
    });
  }

  // With the person's own token: GitHub records who merged, and its branch
  // rules judge that person, not ronin.
  async merge(ref: ExternalRef, as: IdentityRef, opts: MergeOptions = {}): Promise<void> {
    const { repo, number } = this.parseRef(ref);
    this.mustBePerson(as);

    const client = await this.clientFor(as);
    const pull = await this.restPull(client, repo, number);
    if (pull.merged) return;
    if (pull.state !== 'open') throw new IntegrationError('conflict', `${ref.id} está cerrado`);

    await client.rest('PUT', `/repos/${repo.fullName}/pulls/${number}/merge`, {
      merge_method: this.mergeMethod,
      ...(opts.expectedHeadSha !== undefined ? { sha: opts.expectedHeadSha } : {}),
    });
  }

  // Turning it on goes as the person, who GitHub then merges as; turning it
  // off, with the connection's own token.
  private async doSetAutoMerge(ref: ExternalRef, as: IdentityRef | null): Promise<void> {
    const { repo, number } = this.parseRef(ref);
    if (as) this.mustBePerson(as);

    const client = as ? await this.clientFor(as) : this.client;
    const node = await this.pullRequestNode(client, repo, number);
    if (node.state !== 'OPEN') throw new IntegrationError('conflict', `${ref.id} no está abierto`);

    const enabledBy = node.autoMergeRequest ? identityOf(node.autoMergeRequest.enabledBy) : null;
    if (!as) {
      if (node.autoMergeRequest) await client.graphql(DISABLE_AUTO_MERGE, { pullRequestId: node.id });
      return;
    }
    if (node.autoMergeRequest && sameIdentity(enabledBy, as)) return;

    try {
      await client.graphql(ENABLE_AUTO_MERGE, { pullRequestId: node.id, mergeMethod: this.mergeMethod.toUpperCase() });
    } catch (error) {
      // Nothing to wait for: GitHub wants it merged now, not later.
      if (isIntegrationError(error, 'invalid') && /clean status/i.test(error.message)) {
        throw new IntegrationError('conflict', `${ref.id} se puede mergear ya: no hay nada que esperar para el auto-merge`, { cause: error });
      }
      throw error;
    }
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
  async runsCi(project: ProjectRef): Promise<boolean> {
    const known = this.ci.get(project.repo);
    if (known && this.now().getTime() - known.at < CI_TTL_MS) return known.value;
    const read = () =>
      this.client
        .rest<{ total_count?: unknown }>('GET', `/repos/${repoOf(project.repo).fullName}/actions/workflows?per_page=1`)
        .then(({ data }) => (typeof data.total_count === 'number' ? data.total_count > 0 : null))
        .catch(() => null);
    const value = this.rememberCi ? this.rememberCi(project.repo, read) : read().then((runs) => runs ?? true);
    this.ci.set(project.repo, { at: this.now().getTime(), value });
    return value;
  }

  private mustBePerson(as: IdentityRef): void {
    if (this.actor.distinctActor && sameIdentity(as, this.actor.identity)) {
      throw new IntegrationError('forbidden', 'mergear es de una persona: no se mergea con la cuenta de la integración');
    }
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

  // The pull requests of a repo by number, in as few queries as fit; one
  // that isn't a pull request is left out.
  private async pullRequestNodes(repo: Repo, numbers: number[]): Promise<Map<number, PullRequestNode>> {
    const nodes = new Map<number, PullRequestNode>();

    for (let start = 0; start < numbers.length; start += PULLS_PER_QUERY) {
      const chunk = numbers.slice(start, start + PULLS_PER_QUERY);
      const variables: Record<string, unknown> = { owner: repo.owner, name: repo.name };
      chunk.forEach((n, i) => (variables[`n${i}`] = n));

      const data = await this.client.graphql<{ repository: Record<string, PullRequestNode | null> | null }>(pullRequestsQuery(chunk.length), variables, {
        missingOk: true,
      });
      if (!data?.repository) throw new IntegrationError('not_found', `GitHub: no hay un repositorio ${repo.fullName}`);

      chunk.forEach((n, i) => {
        const node = data.repository![`p${i}`];
        if (node) nodes.set(n, node);
      });
    }

    return nodes;
  }

  private async restPull(client: GithubClient, repo: Repo, number: number): Promise<RestPull> {
    return (await client.rest<RestPull>('GET', `/repos/${repo.fullName}/pulls/${number}`)).data;
  }

  private async openPullOf(repo: Repo, branch: string): Promise<RestPull | null> {
    const head = encodeURIComponent(`${repo.owner}:${branch}`);
    const { data } = await this.client.rest<RestPull[]>('GET', `/repos/${repo.fullName}/pulls?head=${head}&state=open&per_page=1`);

    return data[0] ?? null;
  }

  private view(repo: Repo, node: PullRequestNode): ExternalChange {
    const ref = this.refOf(repo, node.number, node.url);
    const commit = node.commits.nodes[0]?.commit;

    return {
      ref,
      project: { repo: repo.fullName },
      key: ref.id,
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
      url: node.url,
      updatedAt: new Date(node.updatedAt),
    };
  }

  private refOf(repo: Repo, number: number, url: string): ExternalRef {
    return { connectionId: this.connectionId, kind: 'change', id: `${repo.fullName}#${number}`, url };
  }

  private commentRef(id: string, url: string): ExternalRef {
    return commentRef(this.connectionId, { id, url });
  }

  private parseRef(ref: ExternalRef): { repo: Repo; number: number } {
    const key = ref.connectionId === this.connectionId && ref.kind === 'change' ? parseKey(ref.id) : null;
    if (!key) throw new IntegrationError('not_found', `GitHub: ${ref.kind} ${ref.id} no es un pull request de la conexión ${this.connectionId}`);

    return key;
  }
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function stateOf(state: PullRequestNode['state']): ChangeState {
  if (state === 'MERGED') return 'merged';
  if (state === 'CLOSED') return 'closed';

  return 'open';
}

function identityOf(node: ActorNode | null): IdentityRef | null {
  if (!node) return null;

  return { id: node.databaseId !== undefined ? String(node.databaseId) : node.login, login: node.login };
}

function checkOf(context: RollupContext): Check {
  if (context.__typename === 'StatusContext') {
    return { name: context.context, state: statusStateOf(context.state), ...(context.targetUrl ? { url: context.targetUrl } : {}) };
  }

  return { name: context.name, state: checkRunStateOf(context.status, context.conclusion), ...(context.detailsUrl ? { url: context.detailsUrl } : {}) };
}

function statusStateOf(state: string): Check['state'] {
  if (state === 'SUCCESS') return 'success';
  if (state === 'FAILURE' || state === 'ERROR') return 'failure';

  return 'pending';
}

function checkRunStateOf(status: string, conclusion: string | null): Check['state'] {
  if (status !== 'COMPLETED') return 'pending';
  if (conclusion === 'SUCCESS' || conclusion === 'NEUTRAL') return 'success';
  if (conclusion === 'SKIPPED') return 'skipped';

  return 'failure';
}

// Only an approval or a request for changes, or a plain comment: dismissed
// and pending reviews don't count.
function reviewOf(node: PullRequestNode['latestReviews']['nodes'][number]): Review[] {
  const state =
    node.state === 'APPROVED' ? 'approved' : node.state === 'CHANGES_REQUESTED' ? 'changes_requested' : node.state === 'COMMENTED' ? 'commented' : null;
  const author = identityOf(node.author);
  if (!state || !author || !node.submittedAt) return [];

  return [{ author, state, body: node.body, at: new Date(node.submittedAt), commitSha: node.commit?.oid ?? '' }];
}

function decisionOf(decision: PullRequestNode['reviewDecision']): ReviewDecision | null {
  if (decision === 'APPROVED') return 'approved';
  if (decision === 'CHANGES_REQUESTED') return 'changes_requested';
  if (decision === 'REVIEW_REQUIRED') return 'review_required';

  return null;
}

function isCursorState(state: unknown): state is CursorState {
  return isFeedPosition(state) && (state as Partial<CursorState>).v === 1;
}
