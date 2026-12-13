import type { IdentityRef } from '@platform/integrations/contract/common.js';
import type { ProjectRef } from '@platform/integrations/contract/code.js';
import type { ClosedWork, ExternalWork } from '@platform/integrations/contract/issues.js';
import type { GithubClient } from '../client.js';
import type { Repo, RestIssue } from '../shared.js';

// GithubIssues' lists (issues.ts): the open issues of its repos, the ones
// assigned to its account, and the ones closed lately with the pull
// request that closed them. Pull requests share the issues' lists, and are
// left out.

export interface GithubListsCore {
  readonly actor: { profile: string; identity: IdentityRef | null };
  reposFor(project?: ProjectRef): Repo[];
  view(repo: Repo, issue: RestIssue): ExternalWork;
}

const DEFAULT_FIRST = 50;

// GitHub's most per page.
const PER_PAGE = 100;

// However many pull requests a page brings, at most this many pages a repo.
const MAX_PAGES = 10;

// The issues of a repo the list's query brings, the last changed first, by
// pages until `first` of them aren't pull requests.
async function issuesOf(client: GithubClient, repo: Repo, query: string, first: number): Promise<RestIssue[]> {
  const issues: RestIssue[] = [];
  const perPage = Math.min(PER_PAGE, first);

  for (let page = 1; page <= MAX_PAGES && issues.length < first; page++) {
    const { data } = await client.rest<RestIssue[]>(
      'GET',
      `/repos/${repo.fullName}/issues?${query}&sort=updated&direction=desc&per_page=${perPage}${page > 1 ? `&page=${page}` : ''}`,
    );
    issues.push(...data.filter((issue) => !issue.pull_request));
    if (data.length < perPage) break;
  }

  return issues.slice(0, first);
}

async function listed(core: GithubListsCore, client: GithubClient, query: string, opts: { first?: number; project?: ProjectRef }): Promise<ExternalWork[]> {
  const first = opts.first ?? DEFAULT_FIRST;
  const works: ExternalWork[] = [];

  for (const repo of core.reposFor(opts.project)) {
    works.push(...(await issuesOf(client, repo, query, first)).map((issue) => core.view(repo, issue)));
  }

  return works.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()).slice(0, first);
}

export function openWorks(core: GithubListsCore, client: GithubClient, opts: { first?: number; project?: ProjectRef }): Promise<ExternalWork[]> {
  return listed(core, client, 'state=open', opts);
}

// GitHub assigns people by login, never an app's bot: with an app, none.
export async function assigned(core: GithubListsCore, client: GithubClient, opts: { first?: number; project?: ProjectRef }): Promise<ExternalWork[]> {
  const login = core.actor.profile === 'app' ? null : core.actor.identity?.login;
  if (!login) return [];

  return listed(core, client, `state=open&assignee=${encodeURIComponent(login)}`, opts);
}

// The pull request whose merge closed it: its ClosedEvent's closer, or else
// the last merged one that said it closes it.
const ISSUE_CLOSER = `timelineItems(itemTypes: [CLOSED_EVENT], last: 1) { nodes { ... on ClosedEvent { closer { __typename ... on PullRequest { number repository { nameWithOwner } } } } } }
      closedByPullRequestsReferences(first: 5, includeClosedPrs: true) { nodes { number state repository { nameWithOwner } } }`;

// Several issues of a repo in one query, an alias each: iK is the number in $nK.
export function issueClosersQuery(count: number): string {
  const vars = Array.from({ length: count }, (_, i) => `, $n${i}: Int!`).join('');
  const fields = Array.from({ length: count }, (_, i) => `i${i}: issue(number: $n${i}) { ${ISSUE_CLOSER} }`).join('\n    ');

  return `query IssueClosers($owner: String!, $name: String!${vars}) {
  repository(owner: $owner, name: $name) {
    ${fields}
  }
}`;
}

type PullOf = { number: number; repository: { nameWithOwner: string } };

interface CloserNode {
  timelineItems?: { nodes: Array<{ closer?: ({ __typename?: string } & Partial<PullOf>) | null }> };
  closedByPullRequestsReferences?: { nodes: Array<PullOf & { state: string }> };
}

function closerOf(node: CloserNode | null | undefined): string | null {
  const closer = node?.timelineItems?.nodes.at(-1)?.closer;
  const merged = node?.closedByPullRequestsReferences?.nodes.filter((pr) => pr.state === 'MERGED').at(-1);
  const pull = closer?.__typename === 'PullRequest' && closer.number && closer.repository ? (closer as PullOf) : merged;

  return pull ? `${pull.repository.nameWithOwner}#${pull.number}` : null;
}

// The closed issues, the last changed first, and what closed each: one
// query per repo for all of them.
export async function closedWorks(core: GithubListsCore, client: GithubClient, opts: { first?: number; project?: ProjectRef }): Promise<ClosedWork[]> {
  const first = opts.first ?? DEFAULT_FIRST;
  const works: ClosedWork[] = [];

  for (const repo of core.reposFor(opts.project)) {
    const issues = await issuesOf(client, repo, 'state=closed', first);
    if (issues.length === 0) continue;

    const variables: Record<string, unknown> = { owner: repo.owner, name: repo.name };
    issues.forEach((issue, i) => (variables[`n${i}`] = issue.number));
    const data = await client.graphql<{ repository: Record<string, CloserNode | null> | null }>(issueClosersQuery(issues.length), variables, {
      missingOk: true,
    });
    works.push(...issues.map((issue, i) => ({ ...core.view(repo, issue), closedBy: closerOf(data?.repository?.[`i${i}`]) })));
  }

  return works.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()).slice(0, first);
}
