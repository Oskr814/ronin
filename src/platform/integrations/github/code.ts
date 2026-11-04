import { createHash } from 'node:crypto';
import type { ActorProfile, ChangeState } from '@platform/db/schema.js';
import { actorOf, sameIdentity, type Actor, type Cursor, type ExternalRef, type IdempotencyKey, type IdentityRef, type Page } from '../contract/common.js';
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
} from '../contract/code.js';
import { IntegrationError, isIntegrationError } from '../contract/errors.js';
import { nextPageOf, type GithubClient } from './client.js';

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
}

const DEFAULT_CAPS: CodeCapabilities = { nativeAutoMerge: true, requiredChecks: true, webhooks: true };

const DEFAULT_PAGE_SIZE = 50;

// GitHub's limit for a commit status' description.
const STATUS_DESCRIPTION_MAX = 140;

const REVIEW_COMMENT = 'review-comment:';

const AUTHOR = `login ... on User { databaseId } ... on Bot { databaseId } ... on Mannequin { databaseId }`;

const PULL_REQUEST_QUERY = `query PullRequest($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      id number title body url state isDraft headRefName headRefOid baseRefName mergeable updatedAt
      author { ${AUTHOR} }
      autoMergeRequest { enabledBy { ${AUTHOR} } }
      latestReviews(first: 100) { nodes { author { ${AUTHOR} } state body submittedAt } }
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
      }
    }
  }
}`;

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
  updatedAt: string;
  author: ActorNode | null;
  autoMergeRequest: { enabledBy: ActorNode | null } | null;
  latestReviews: { nodes: { author: ActorNode | null; state: string; body: string; submittedAt: string | null }[] };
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

interface RestIssue {
  number: number;
  updated_at: string;
  pull_request?: unknown;
}

interface RestComment {
  id: number;
  body: string | null;
  html_url: string;
}

// What changedSince keeps between reads: the last `updated_at` it reached,
// and a digest of each change it returned at that very second. GitHub's
// timestamps are whole seconds and `since` includes that second, so the
// next read starts there again and tells apart, by digest, what's already
// been returned from what changed again within the same second.
interface CursorState {
  v: 1;
  at: string | null;
  seen: Record<string, string>;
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

  constructor(opts: GithubCodeOptions) {
    this.connectionId = opts.connectionId;
    this.client = opts.client;
    this.clientFor = opts.clientFor;
    this.actor = actorOf(opts.profile, opts.identity);
    this.capabilities = { ...DEFAULT_CAPS, ...opts.capabilities };
    this.mergeMethod = opts.mergeMethod ?? 'merge';
    this.pageSize = opts.pageSize ?? DEFAULT_PAGE_SIZE;
    if (this.capabilities.nativeAutoMerge) this.setAutoMerge = (ref, as) => this.doSetAutoMerge(ref, as);
  }

  // With a user's token (a service account, the dev's), the identity is
  // whoever GET /user says. An installation token can't ask that: an app's
  // connection passes its bot's identity to the constructor.
  static async connect(opts: Omit<GithubCodeOptions, 'identity'>): Promise<GithubCode> {
    const { data } = await opts.client.rest<{ id: number; login: string }>('GET', '/user');

    return new GithubCode({ ...opts, identity: { id: String(data.id), login: data.login } });
  }

  // Through the issues list, which takes `since` (GitHub's pull request
  // lists don't), oldest change first; pull requests and issues share it,
  // and the issues only move the cursor forward.
  async changedSince(project: ProjectRef, cursor: Cursor | null): Promise<Page<ExternalChange>> {
    const repo = repoOf(project);
    const state = decodeCursor(cursor);
    const query = new URLSearchParams({ state: 'all', sort: 'updated', direction: 'asc', per_page: String(this.pageSize) });
    if (state.at) query.set('since', state.at);

    const items: ExternalChange[] = [];
    const seen: Record<string, string> = {};
    let at = state.at;
    let path: string | null = `/repos/${repo.fullName}/issues?${query}`;
    let hasMore = false;

    while (path) {
      const page: { data: RestIssue[]; headers: Headers } = await this.client.rest<RestIssue[]>('GET', path);
      let onlyBoundary = true;

      for (const issue of page.data) {
        const updatedAt = issue.updated_at;
        if (updatedAt !== state.at) onlyBoundary = false;
        if (updatedAt !== at) {
          at = updatedAt;
          for (const key of Object.keys(seen)) delete seen[key];
        }
        if (!issue.pull_request) continue;

        const change = await this.read(repo, issue.number).catch((e: unknown) => {
          // Gone between the list and the read (a transferred repo): nothing to say.
          if (isIntegrationError(e, 'not_found')) return null;
          throw e;
        });
        if (!change) continue;

        const digest = digestOf(change);
        seen[issue.number] = digest;
        if (updatedAt === state.at && state.seen[issue.number] === digest) continue;

        items.push(change);
      }

      const next = nextPageOf(page.headers.get('link'));
      hasMore = next !== null;
      // Another page only while this one was all of the boundary second:
      // otherwise the next read starts again from `since`, and a list that
      // shifted under a page walk can't skip anything.
      path = hasMore && onlyBoundary && page.data.length > 0 ? next : null;
    }

    if (at === state.at) Object.assign(seen, { ...state.seen, ...seen });

    return { items, next: encodeCursor({ v: 1, at, seen }), hasMore };
  }

  async getChange(ref: ExternalRef): Promise<ExternalChange> {
    const { repo, number } = this.parseRef(ref);

    return this.read(repo, number);
  }

  async openChange(input: OpenChange): Promise<ExternalRef> {
    const repo = repoOf(input.project);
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

  async comment(ref: ExternalRef, body: string, key: IdempotencyKey, line?: LineRef): Promise<ExternalRef> {
    const { repo, number } = this.parseRef(ref);
    const marker = markerOf(key);
    const base = `/repos/${repo.fullName}`;

    if (line) {
      const existing = (await this.client.paginate<RestComment>(`${base}/pulls/${number}/comments`)).find((c) => c.body?.includes(marker));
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

    const existing = (await this.client.paginate<RestComment>(`${base}/issues/${number}/comments`)).find((c) => c.body?.includes(marker));
    if (existing) return this.commentRef(String(existing.id), existing.html_url);

    const { data } = await this.client.rest<RestComment>('POST', `${base}/issues/${number}/comments`, { body: withMarker(body, marker) });

    return this.commentRef(String(data.id), data.html_url);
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
    if (!node) throw new IntegrationError('not_found', `GitHub: no hay un PR ${repo.fullName}#${number}`);

    return node;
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
    return { connectionId: this.connectionId, kind: 'comment', id, url };
  }

  private parseRef(ref: ExternalRef): { repo: Repo; number: number } {
    const match = /^([^/\s]+\/[^#\s]+)#(\d+)$/.exec(ref.id);
    if (ref.connectionId !== this.connectionId || ref.kind !== 'change' || !match) {
      throw new IntegrationError('not_found', `GitHub: ${ref.kind} ${ref.id} no es un PR de la conexión ${this.connectionId}`);
    }

    return { repo: repoOf({ repo: match[1]! }), number: Number(match[2]) };
  }
}

interface Repo {
  owner: string;
  name: string;
  fullName: string;
}

function repoOf(project: ProjectRef): Repo {
  const [owner, name, ...rest] = project.repo.split('/');
  if (!owner || !name || rest.length > 0) throw new IntegrationError('invalid', `GitHub: ${project.repo} no es owner/repo`);

  return { owner, name, fullName: `${owner}/${name}` };
}

// The key, percent-encoded, so nothing in it (`-->`, a newline) can close
// the HTML comment early or show up in the rendered body.
export function markerOf(key: IdempotencyKey): string {
  const safe = encodeURIComponent(key).replace(/[-!'()*~.]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);

  return `<!-- ronin:key=${safe} -->`;
}

function withMarker(body: string, marker: string): string {
  return `${body}\n\n${marker}`;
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

  return [{ author, state, body: node.body, at: new Date(node.submittedAt) }];
}

function digestOf(change: ExternalChange): string {
  return createHash('sha256').update(JSON.stringify(change)).digest('base64url').slice(0, 16);
}

function encodeCursor(state: CursorState): Cursor {
  return Buffer.from(JSON.stringify(state)).toString('base64url');
}

function decodeCursor(cursor: Cursor | null): CursorState {
  if (cursor === null) return { v: 1, at: null, seen: {} };

  try {
    const state = JSON.parse(Buffer.from(cursor, 'base64url').toString()) as CursorState;
    if (state.v !== 1 || (state.at !== null && typeof state.at !== 'string') || typeof state.seen !== 'object' || state.seen === null) throw new Error('forma');

    return state;
  } catch (error) {
    throw new IntegrationError('invalid', 'GitHub: un cursor que no es de este adaptador', { cause: error });
  }
}
