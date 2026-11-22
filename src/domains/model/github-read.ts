import { LABEL_MANAGED } from '@platform/config/config.js';
import { ghGraphql } from '@platform/github/github.js';
import { parseRepo } from '@platform/github/rest.js';
import { parseSlices } from '@platform/integrations/github/checklist.js';
import type { GithubComment, GithubIssue, GithubPr, Snapshot } from './mapping.js';

// What the import reads from GitHub (#501, §8 step 1): one GraphQL query
// per page, with everything the mapping needs — labels, bodies (the
// checklist), assignees and the first comments of the issues (Linear's
// linkback), the last ones of the PRs (where a spec PR's work went). Four
// lists in the same query, each paged on its own until it ends: the open
// issues with `ronin`, the ones closed since `since`, the open PRs and
// the ones closed or merged since `since`. A repo with under 50 of each is
// one call. Then, at most one more for the PRs a checklist points to that
// none of those lists had (an old slice's), by number.

const PAGE = 50;
const MAX_PAGES = 10;

const ISSUE_FIELDS = `number title url body state createdAt updatedAt closedAt
  labels(first: 50) { nodes { name } }
  assignees(first: 10) { nodes { login } }
  comments(first: 10) { nodes { author { login } body } }`;
const PR_FIELDS = `number title url body state isDraft headRefName headRefOid createdAt updatedAt
  labels(first: 50) { nodes { name } }
  comments(last: 20) { nodes { author { login } body } }`;

type Page<T> = { nodes: T[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
type RawComment = { author: { login: string } | null; body: string };
type RawIssue = Omit<GithubIssue, 'labels' | 'assignees' | 'comments' | 'body'> & {
  body: string | null;
  labels: { nodes: Array<{ name: string }> };
  assignees: { nodes: Array<{ login: string }> };
  comments: { nodes: RawComment[] };
};
type RawPr = Omit<GithubPr, 'labels' | 'comments' | 'body'> & {
  body: string | null;
  labels: { nodes: Array<{ name: string }> };
  comments: { nodes: RawComment[] };
};

const comments = (c: { nodes: RawComment[] }): GithubComment[] => c.nodes.map((n) => ({ author: n.author?.login ?? '', body: n.body }));

export function issueOf(raw: RawIssue): GithubIssue {
  return {
    ...raw,
    body: raw.body ?? '',
    labels: raw.labels.nodes.map((l) => l.name),
    assignees: raw.assignees.nodes.map((a) => a.login),
    comments: comments(raw.comments),
  };
}

export function prOf(raw: RawPr): GithubPr {
  return { ...raw, body: raw.body ?? '', labels: raw.labels.nodes.map((l) => l.name), comments: comments(raw.comments) };
}

interface List {
  alias: string;
  connection: (after: string | null) => string;
  // Whether a closed list already went past `since` (newest first).
  closed: boolean;
}

const after = (cursor: string | null) => (cursor ? `, after: ${JSON.stringify(cursor)}` : '');
const LISTS: List[] = [
  {
    alias: 'openIssues',
    closed: false,
    connection: (c) =>
      `issues(states: OPEN, labels: [${JSON.stringify(LABEL_MANAGED)}], first: ${PAGE}, orderBy: { field: UPDATED_AT, direction: DESC }${after(c)}) { nodes { ${ISSUE_FIELDS} } pageInfo { hasNextPage endCursor } }`,
  },
  {
    alias: 'closedIssues',
    closed: true,
    connection: (c) =>
      `issues(states: CLOSED, labels: [${JSON.stringify(LABEL_MANAGED)}], first: ${PAGE}, orderBy: { field: UPDATED_AT, direction: DESC }${after(c)}) { nodes { ${ISSUE_FIELDS} } pageInfo { hasNextPage endCursor } }`,
  },
  {
    alias: 'openPrs',
    closed: false,
    connection: (c) =>
      `pullRequests(states: OPEN, first: ${PAGE}, orderBy: { field: UPDATED_AT, direction: DESC }${after(c)}) { nodes { ${PR_FIELDS} } pageInfo { hasNextPage endCursor } }`,
  },
  {
    alias: 'closedPrs',
    closed: true,
    connection: (c) =>
      `pullRequests(states: [CLOSED, MERGED], first: ${PAGE}, orderBy: { field: UPDATED_AT, direction: DESC }${after(c)}) { nodes { ${PR_FIELDS} } pageInfo { hasNextPage endCursor } }`,
  },
];

export type Graphql = <T>(query: string, variables: Record<string, string | number | undefined>) => Promise<T>;

// Returns the snapshot and how many calls it took.
export async function readSnapshot(repo: string, since: Date, graphql: Graphql = ghGraphql): Promise<{ snapshot: Snapshot; calls: number }> {
  const { owner, name } = parseRepo(repo);
  const issues = new Map<number, GithubIssue>();
  const prs = new Map<number, GithubPr>();
  const cursors = new Map<string, string | null>(LISTS.map((l) => [l.alias, null]));
  let calls = 0;

  for (let page = 0; cursors.size && page < MAX_PAGES; page++) {
    const pending = LISTS.filter((l) => cursors.has(l.alias));
    const query = `query($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) { ${pending.map((l) => `${l.alias}: ${l.connection(cursors.get(l.alias)!)}`).join('\n')} } }`;
    const raw = await graphql<{ data: { repository: Record<string, Page<RawIssue | RawPr>> } }>(query, { owner, repo: name });
    calls++;

    for (const list of pending) {
      const got = raw.data.repository[list.alias];
      let past = false;

      for (const node of got.nodes) {
        if (list.closed && Date.parse(node.updatedAt) < since.getTime()) {
          past = true;
          continue;
        }

        if (list.alias.endsWith('Issues')) issues.set(node.number, issueOf(node as RawIssue));
        else prs.set(node.number, prOf(node as RawPr));
      }

      if (got.pageInfo.hasNextPage && !past) cursors.set(list.alias, got.pageInfo.endCursor);
      else cursors.delete(list.alias);
    }
  }

  // The PRs a checklist of those issues points to that weren't in the lists.
  const missing = [
    ...new Set(
      [...issues.values()].flatMap((i) =>
        parseSlices(i.body)
          .map((s) => s.prNumber)
          .filter((n): n is number => n !== null && !prs.has(n)),
      ),
    ),
  ].slice(0, 100);

  if (missing.length) {
    const query = `query($owner: String!, $repo: String!) { repository(owner: $owner, name: $repo) { ${missing.map((n) => `pr${n}: issueOrPullRequest(number: ${n}) { ... on PullRequest { ${PR_FIELDS} } }`).join('\n')} } }`;
    // An issue's number comes back empty; one that doesn't exist fails the
    // whole call, and those slices stay without their PR (pr.not_found).
    const raw = await graphql<{ data: { repository: Record<string, Partial<RawPr> | null> } }>(query, { owner, repo: name }).catch(() => null);
    calls++;
    for (const node of Object.values(raw?.data?.repository ?? {})) if (node?.number !== undefined) prs.set(node.number, prOf(node as RawPr));
  }

  return { snapshot: { repo, issues: [...issues.values()], prs: [...prs.values()] }, calls };
}
