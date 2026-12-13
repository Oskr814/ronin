import type { ActivityRead, ChangeActivity, Release, WorkActivity } from '../contract/activity.js';
import type { Cursor, IdentityRef, Page } from '../contract/common.js';
import { IntegrationError } from '../contract/errors.js';
import type { GithubClient } from './client.js';
import type { Repo } from './shared.js';

// What a repo's issues and pull requests went through, and its releases,
// for Métricas (#839, contract/activity.ts), by GraphQL: from the one
// updated last back to the cursor, a little before it, since an item
// updated while the read went could have come in a page already read.

const OVERLAP_MS = 5 * 60_000;
// A guard against a loop, not a limit anyone should reach: 200 pages are
// 10 000 issues.
const MAX_PAGES = 200;

const ACTOR = 'login ... on User { databaseId } ... on Bot { databaseId } ... on Mannequin { databaseId }';

const issuesQuery = (states: string) => `
query($owner: String!, $repo: String!, $after: String) {
  repository(owner: $owner, name: $repo) {
    issues(first: 50, after: $after, states: ${states}, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes {
        number title url createdAt updatedAt closedAt stateReason
        assignees(first: 10) { nodes { login databaseId } }
        labels(first: 30) { nodes { name } }
        timelineItems(first: 100, itemTypes: [REOPENED_EVENT]) { nodes { __typename ... on ReopenedEvent { createdAt } } }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

const pullsQuery = (states: string) => `
query($owner: String!, $repo: String!, $after: String) {
  repository(owner: $owner, name: $repo) {
    pullRequests(first: 40, after: $after, states: ${states}, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes {
        number title url createdAt updatedAt mergedAt closedAt isDraft
        author { ${ACTOR} }
        closingIssuesReferences(first: 5) { nodes { number repository { nameWithOwner } } }
        reviews(first: 50) { nodes { author { ${ACTOR} } state submittedAt } }
        timelineItems(first: 100, itemTypes: [REVIEW_REQUESTED_EVENT, READY_FOR_REVIEW_EVENT]) {
          nodes {
            __typename
            ... on ReviewRequestedEvent { createdAt requestedReviewer { ... on User { login databaseId } } }
            ... on ReadyForReviewEvent { createdAt }
          }
        }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

const RELEASES_QUERY = `
query RepoReleases($owner: String!, $repo: String!, $after: String) {
  repository(owner: $owner, name: $repo) {
    releases(first: 100, after: $after, orderBy: { field: CREATED_AT, direction: DESC }) {
      nodes { tagName name url createdAt publishedAt isPrerelease isDraft }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

interface Connection<T> {
  nodes: T[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}
type RepositoryOf<T> = { repository: Record<string, Connection<T>> | null };

interface Actor {
  login: string;
  databaseId?: number;
}
interface IssueNode {
  number: number;
  title: string;
  url: string;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  stateReason: string | null;
  assignees: { nodes: Actor[] };
  labels: { nodes: Array<{ name: string }> };
  timelineItems: { nodes: Array<{ __typename: string; createdAt?: string }> };
}
interface PullNode {
  number: number;
  title: string;
  url: string;
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
  closedAt: string | null;
  isDraft: boolean;
  author: Actor | null;
  closingIssuesReferences: { nodes: Array<{ number: number; repository: { nameWithOwner: string } }> };
  reviews: { nodes: Array<{ author: Actor | null; state: string; submittedAt: string | null }> };
  timelineItems: { nodes: Array<{ __typename: string; createdAt?: string; requestedReviewer?: Actor | null }> };
}

const identity = (a: Actor): IdentityRef => ({ id: a.databaseId !== undefined ? String(a.databaseId) : a.login, login: a.login });
const date = (iso: string | null) => (iso ? new Date(iso) : null);

export function workOf(repo: Repo, n: IssueNode): WorkActivity {
  return {
    key: `${repo.fullName}#${n.number}`,
    title: n.title,
    url: n.url,
    createdAt: new Date(n.createdAt),
    updatedAt: new Date(n.updatedAt),
    closedAt: date(n.closedAt),
    closedReason: n.closedAt ? (n.stateReason === 'NOT_PLANNED' || n.stateReason === 'DUPLICATE' ? 'not_planned' : 'completed') : null,
    assignees: n.assignees.nodes.map(identity),
    labels: n.labels.nodes.map((l) => l.name),
    reopenedAt: n.timelineItems.nodes.filter((e) => e.__typename === 'ReopenedEvent' && e.createdAt).map((e) => new Date(e.createdAt!)),
  };
}

export function changeOf(repo: Repo, n: PullNode): ChangeActivity {
  const events = n.timelineItems.nodes;
  const ready = events.filter((e) => e.__typename === 'ReadyForReviewEvent' && e.createdAt).map((e) => e.createdAt!);

  return {
    key: `${repo.fullName}#${n.number}`,
    title: n.title,
    url: n.url,
    author: n.author ? identity(n.author) : null,
    createdAt: new Date(n.createdAt),
    updatedAt: new Date(n.updatedAt),
    mergedAt: date(n.mergedAt),
    closedAt: date(n.closedAt),
    draft: n.isDraft,
    readyAt: date(ready.at(-1) ?? null),
    requests: events
      .filter((e) => e.__typename === 'ReviewRequestedEvent' && e.requestedReviewer?.login && e.createdAt)
      .map((e) => ({ reviewer: identity(e.requestedReviewer!), at: new Date(e.createdAt!) })),
    // A pending review (not sent yet) has no date.
    reviews: n.reviews.nodes
      .filter((r) => r.submittedAt && r.author)
      .map((r) => ({ author: identity(r.author!), state: r.state, at: new Date(r.submittedAt!) })),
    closes: n.closingIssuesReferences.nodes.map((i) => `${i.repository.nameWithOwner}#${i.number}`),
  };
}

// Pages, the last updated first, until one older than `since` (epoch ms).
async function pages<T extends { updatedAt: string }>(client: GithubClient, query: string, field: string, repo: Repo, since: number): Promise<T[]> {
  const out: T[] = [];
  let after: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const data: RepositoryOf<T> = await client.graphql<RepositoryOf<T>>(query, { owner: repo.owner, repo: repo.name, after });
    if (!data.repository) throw new IntegrationError('not_found', `GitHub: no hay un repositorio ${repo.fullName}`);

    const { nodes, pageInfo } = data.repository[field]!;
    const fresh = nodes.filter((n) => Date.parse(n.updatedAt) >= since);
    out.push(...fresh);
    if (fresh.length < nodes.length || !pageInfo.hasNextPage || !pageInfo.endCursor) break;
    after = pageInfo.endCursor;
  }

  return out;
}

interface ActivityCursor {
  since: string;
}

function sinceOf(cursor: Cursor | null, opts: ActivityRead): number {
  if (!cursor) return opts.since.getTime();

  try {
    const c = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as ActivityCursor;
    if (typeof c.since !== 'string') throw new Error('sin since');

    return Date.parse(c.since) - OVERLAP_MS;
  } catch {
    throw new IntegrationError('invalid', 'ese cursor no es de la actividad de GitHub');
  }
}

// What was read, and the cursor that reads after its last change.
async function read<N extends { updatedAt: string; number: number }, A>(
  client: GithubClient,
  repo: Repo,
  cursor: Cursor | null,
  opts: ActivityRead,
  query: (states: string) => string,
  field: string,
  all: string,
  toItem: (repo: Repo, n: N) => A,
): Promise<Page<A>> {
  const since = sinceOf(cursor, opts);
  const byNumber = new Map<number, N>();
  for (const n of await pages<N>(client, query(all), field, repo, since)) byNumber.set(n.number, n);
  // The first read: what's open, however long ago it last moved.
  if (!cursor) for (const n of await pages<N>(client, query('[OPEN]'), field, repo, 0)) if (!byNumber.has(n.number)) byNumber.set(n.number, n);

  const nodes = [...byNumber.values()];
  const last = nodes.reduce((max, n) => Math.max(max, Date.parse(n.updatedAt)), cursor ? since + OVERLAP_MS : opts.since.getTime());
  const next = Buffer.from(JSON.stringify({ since: new Date(last).toISOString() } satisfies ActivityCursor)).toString('base64url');

  return { items: nodes.map((n) => toItem(repo, n)), next, hasMore: false };
}

export function repoWorkActivity(client: GithubClient, repo: Repo, cursor: Cursor | null, opts: ActivityRead): Promise<Page<WorkActivity>> {
  return read<IssueNode, WorkActivity>(client, repo, cursor, opts, issuesQuery, 'issues', '[OPEN, CLOSED]', workOf);
}

export function repoChangeActivity(client: GithubClient, repo: Repo, cursor: Cursor | null, opts: ActivityRead): Promise<Page<ChangeActivity>> {
  return read<PullNode, ChangeActivity>(client, repo, cursor, opts, pullsQuery, 'pullRequests', '[OPEN, CLOSED, MERGED]', changeOf);
}

// Every published release since `since`, the newest first, read whole
// each time: there are few, and one can be edited or deleted. With
// `first`, it stops once it has that many.
export async function repoReleases(client: GithubClient, repo: Repo, since: Date, first = Infinity): Promise<Release[]> {
  type Node = { tagName: string; name: string | null; url: string; createdAt: string; publishedAt: string | null; isPrerelease: boolean; isDraft: boolean };
  const out: Release[] = [];
  let after: string | null = null;
  for (let page = 0; page < MAX_PAGES && out.length < first; page++) {
    const data: RepositoryOf<Node> = await client.graphql<RepositoryOf<Node>>(RELEASES_QUERY, { owner: repo.owner, repo: repo.name, after });
    if (!data.repository) throw new IntegrationError('not_found', `GitHub: no hay un repositorio ${repo.fullName}`);

    const { nodes, pageInfo } = data.repository.releases!;
    out.push(
      ...nodes
        .filter((r) => !r.isDraft && r.publishedAt && Date.parse(r.publishedAt) >= since.getTime())
        .map((r) => ({ tag: r.tagName, name: r.name || r.tagName, url: r.url, publishedAt: new Date(r.publishedAt!), prerelease: r.isPrerelease })),
    );
    if (nodes.some((r) => Date.parse(r.createdAt) < since.getTime()) || !pageInfo.hasNextPage || !pageInfo.endCursor) break;
    after = pageInfo.endCursor;
  }

  return out.sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime()).slice(0, first);
}
