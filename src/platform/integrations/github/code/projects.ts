import type { ReachableProject } from '@platform/integrations/contract/code.js';
import type { GithubCode } from '../code.js';

// The repositories the connection's credential reaches (#1438). An App's
// installation lists its own; a token, those of its account, also the ones
// of its organizations.

const PER_PAGE = 100;
// The latest pushed come first: one further down is written by hand.
const MAX_PAGES = 5;

interface RestRepo {
  full_name: string;
  default_branch: string;
  archived?: boolean;
}

export async function listProjects(core: Pick<GithubCode, 'client' | 'actor'>): Promise<ReachableProject[]> {
  const listed: RestRepo[] = [];

  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const repos = await readPage(core, page);
    listed.push(...repos);
    if (repos.length < PER_PAGE) break;
  }

  // An archived one takes no changes.
  return listed.filter((r) => !r.archived).map((r) => ({ repo: r.full_name, defaultBranch: r.default_branch }));
}

async function readPage({ client, actor }: Pick<GithubCode, 'client' | 'actor'>, page: number): Promise<RestRepo[]> {
  if (actor.profile === 'app') {
    const { data } = await client.rest<{ repositories: RestRepo[] }>('GET', `/installation/repositories?per_page=${PER_PAGE}&page=${page}`);

    return data.repositories;
  }

  return (await client.rest<RestRepo[]>('GET', `/user/repos?sort=pushed&per_page=${PER_PAGE}&page=${page}`)).data;
}
