import type { BranchFilter, ProjectBranch, ProjectRef } from '@platform/integrations/contract/code.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { repoOf } from '../shared.js';
import type { GithubCodeCore } from './core.js';

// A repository's branches (#1040), the latest commit first, each with its
// open pull request: what Delegar a ronin offers to start from.
//
// GitHub doesn't order branches by their commit's date (TAG_COMMIT_DATE
// only orders tags: branches come in whatever order), so they're all read,
// up to MAX_READ, and sorted here.

const DEFAULT_FIRST = 100;
const PER_PAGE = 100;
const MAX_READ = 1000;

export const BRANCHES_LIST = `query BranchesList($owner: String!, $name: String!, $query: String, $first: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    refs(refPrefix: "refs/heads/", query: $query, first: $first, after: $after, orderBy: { field: ALPHABETICAL, direction: ASC }) {
      nodes {
        name
        target { ... on Commit { committedDate } }
        associatedPullRequests(states: OPEN, first: 1) { nodes { number title } }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

interface BranchNode {
  name: string;
  target: { committedDate?: string } | null;
  associatedPullRequests: { nodes: Array<{ number: number; title: string }> };
}

interface BranchesPage {
  repository: { refs: { nodes: BranchNode[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } | null;
}

// The repository's main branch (#1437), whatever its name.
export async function defaultBranch(core: GithubCodeCore, project: ProjectRef): Promise<string> {
  const { data } = await core.client.rest<{ default_branch: string }>('GET', `/repos/${repoOf(project.repo).fullName}`);

  return data.default_branch;
}

export async function listBranches(core: GithubCodeCore, project: ProjectRef, filter: BranchFilter = {}): Promise<ProjectBranch[]> {
  const repo = repoOf(project.repo);
  const first = filter.first ?? DEFAULT_FIRST;
  const listed: ProjectBranch[] = [];
  let after: string | null = null;

  do {
    const data: BranchesPage = await core.client.graphql(BRANCHES_LIST, {
      owner: repo.owner,
      name: repo.name,
      query: filter.query || null,
      first: PER_PAGE,
      after,
    });
    if (!data?.repository) throw new IntegrationError('not_found', `GitHub: no hay un repositorio ${repo.fullName}`);

    const page = data.repository.refs;
    for (const node of page.nodes) {
      const pr = node.associatedPullRequests.nodes[0];
      listed.push({
        name: node.name,
        committedAt: node.target?.committedDate ? new Date(node.target.committedDate) : null,
        change: pr ? { number: pr.number, title: pr.title } : null,
      });
    }
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after && listed.length < MAX_READ);

  return listed.sort((a, b) => (b.committedAt?.getTime() ?? 0) - (a.committedAt?.getTime() ?? 0)).slice(0, first);
}
