import type { ActivityRead, WorkActivity } from '../contract/activity.js';
import type { Cursor, Page } from '../contract/common.js';
import { IntegrationError } from '../contract/errors.js';
import type { LinearClient } from './client.js';

// What a Linear team's issues went through, for Métricas (#839,
// contract/activity.ts). Linear doesn't say when an issue was opened again
// without reading its history, issue by issue: reopenedAt stays empty.

const OVERLAP_MS = 5 * 60_000;
// A guard against a loop: 200 pages are 20 000 issues.
const MAX_PAGES = 200;
const PAGE = 100;

const FIELDS = 'identifier title url createdAt updatedAt completedAt canceledAt state { type } assignee { id name } labels { nodes { name } }';

export const ACTIVITY_QUERIES = {
  changed: `query RoninActivity($team: ID!, $since: DateTimeOrDuration!, $first: Int!, $after: String) {
    issues(filter: { team: { id: { eq: $team } }, updatedAt: { gte: $since } }, orderBy: updatedAt, first: $first, after: $after, includeArchived: true) {
      nodes { ${FIELDS} } pageInfo { hasNextPage endCursor } } }`,
  open: `query RoninActivityOpen($team: ID!, $first: Int!, $after: String) {
    issues(filter: { team: { id: { eq: $team } }, state: { type: { nin: ["completed", "canceled", "duplicate"] } } }, orderBy: updatedAt, first: $first, after: $after) {
      nodes { ${FIELDS} } pageInfo { hasNextPage endCursor } } }`,
};

interface Node {
  identifier: string;
  title: string;
  url: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  canceledAt: string | null;
  state: { type: string };
  assignee: { id: string; name: string } | null;
  labels: { nodes: Array<{ name: string }> };
}
type Issues = { issues: { nodes: Node[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } };

export function workOf(n: Node): WorkActivity {
  const closedAt = n.completedAt ?? n.canceledAt;

  return {
    key: n.identifier,
    title: n.title,
    url: n.url,
    createdAt: new Date(n.createdAt),
    updatedAt: new Date(n.updatedAt),
    closedAt: closedAt ? new Date(closedAt) : null,
    closedReason: closedAt ? (n.state.type === 'completed' ? 'completed' : 'not_planned') : null,
    assignees: n.assignee ? [{ id: n.assignee.id, login: n.assignee.name }] : [],
    labels: n.labels.nodes.map((l) => l.name),
    reopenedAt: [],
  };
}

async function all(client: LinearClient, operation: string, query: string, variables: Record<string, unknown>): Promise<Node[]> {
  const out: Node[] = [];
  let after: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const data: Issues = await client.request<Issues>(operation, query, { ...variables, first: PAGE, after });
    out.push(...data.issues.nodes);
    if (!data.issues.pageInfo.hasNextPage || !data.issues.pageInfo.endCursor) break;
    after = data.issues.pageInfo.endCursor;
  }

  return out;
}

function sinceOf(cursor: Cursor | null, opts: ActivityRead): number {
  if (!cursor) return opts.since.getTime();

  try {
    const c = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { since?: unknown };
    if (typeof c.since !== 'string') throw new Error('sin since');

    return Date.parse(c.since) - OVERLAP_MS;
  } catch {
    throw new IntegrationError('invalid', 'ese cursor no es de la actividad de Linear');
  }
}

export async function teamWorkActivity(client: LinearClient, team: string, cursor: Cursor | null, opts: ActivityRead): Promise<Page<WorkActivity>> {
  const since = sinceOf(cursor, opts);
  const byKey = new Map<string, Node>();
  for (const n of await all(client, 'RoninActivity', ACTIVITY_QUERIES.changed, { team, since: new Date(since).toISOString() })) byKey.set(n.identifier, n);
  // The first read: what's open, however long ago it last moved.
  if (!cursor)
    for (const n of await all(client, 'RoninActivityOpen', ACTIVITY_QUERIES.open, { team })) if (!byKey.has(n.identifier)) byKey.set(n.identifier, n);

  const nodes = [...byKey.values()];
  const last = nodes.reduce((max, n) => Math.max(max, Date.parse(n.updatedAt)), cursor ? since + OVERLAP_MS : opts.since.getTime());
  const next = Buffer.from(JSON.stringify({ since: new Date(last).toISOString() })).toString('base64url');

  return { items: nodes.map(workOf), next, hasMore: false };
}
