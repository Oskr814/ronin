import type { ProjectRef } from '@platform/integrations/contract/code.js';
import type { ExternalWork } from '@platform/integrations/contract/issues.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import type { GithubClient } from '../client.js';
import type { Repo, RestIssue } from '../shared.js';

// GithubIssues' search (issues.ts): a number (#12, or owner/repo#12) is
// read in each repo; other text goes to GitHub's issue search, in the
// connection's repos. Pull requests left out.

export interface GithubSearchCore {
  reposFor(project?: ProjectRef): Repo[];
  readIssue(repo: Repo, number: number): Promise<RestIssue>;
  view(repo: Repo, issue: RestIssue): ExternalWork;
}

export async function searchIssues(
  core: GithubSearchCore,
  client: GithubClient,
  query: string,
  opts: { first?: number; project?: ProjectRef },
): Promise<ExternalWork[]> {
  const q = query.trim();
  if (!q) return [];

  const first = opts.first ?? 50;
  const repos = core.reposFor(opts.project);
  const byNumber = /^(?:([\w.-]+\/[\w.-]+))?#?(\d+)$/.exec(q);
  if (byNumber) {
    const [, named, number] = byNumber;
    const found: ExternalWork[] = [];
    for (const repo of repos.filter((r) => !named || r.fullName.toLowerCase() === named.toLowerCase())) {
      const issue = await core.readIssue(repo, Number(number)).catch((error: unknown) => {
        if (error instanceof IntegrationError && error.code === 'not_found') return null;
        throw error;
      });
      if (issue) found.push(core.view(repo, issue));
    }

    return found.slice(0, first);
  }

  const scope = repos.map((r) => `repo:${r.fullName}`).join(' ');
  const { data } = await client.rest<{ items: RestIssue[] }>(
    'GET',
    `/search/issues?q=${encodeURIComponent(`${q} ${scope} is:issue`)}&sort=updated&order=desc&per_page=${Math.min(100, first)}`,
  );

  return data.items.flatMap((issue) => {
    const repo = repos.find((r) => issue.html_url.toLowerCase().includes(`/${r.fullName.toLowerCase()}/issues/`));
    return repo && !issue.pull_request ? [core.view(repo, issue)] : [];
  });
}
