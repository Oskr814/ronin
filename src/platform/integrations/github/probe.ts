import type { GithubClient } from './client.js';

// Whether something changed in a repo, as cheap as GitHub lets ask it (#503):
// for an installation without webhooks, which can't read every issue and PR
// every few minutes with the dev's own token.
//
// - The issues and PRs: the first page of the repo's issues by updated
//   (pull requests included), asked with the ETag of the last answer. An
//   issue or PR that changes (a label, a comment, a push, a close) changes
//   it; when nothing did, GitHub answers 304, which doesn't count against
//   the limit.
// - What doesn't touch a PR's updatedAt: a check that ends, a review's
//   decision, a conflict. Only when asked (some work waits for one): one
//   GraphQL query with every open PR of ronin (its branch, ronin/…), its
//   head, the state of its checks, its review decision and whether it
//   merges. One point of the 5000 an hour.

export interface ProbeState {
  // The ETag of the last first page of issues.
  etag: string | null;
  // What ronin's open PRs looked like, null before the first look.
  prs: string | null;
}

export const NO_PROBE: ProbeState = { etag: null, prs: null };

export interface Probed {
  // Whether something changed since `last`. Never on the first probe: that
  // one only takes the picture.
  changed: boolean;
  next: ProbeState;
}

const ISSUES = (repo: string) => `/repos/${repo}/issues?state=all&sort=updated&direction=desc&per_page=1`;

const OPEN_PRS = `query PullRequestsByUpdated($owner: String!, $name: String!, $first: Int!, $states: [PullRequestState!]) {
  repository(owner: $owner, name: $name) {
    pullRequests(first: $first, states: $states, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes {
        number
        headRefName
        headRefOid
        mergeable
        reviewDecision
        commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
      }
    }
  }
}`;

interface PrNode {
  number: number;
  headRefName: string;
  headRefOid: string;
  mergeable: string | null;
  reviewDecision: string | null;
  commits: { nodes: Array<{ commit: { statusCheckRollup: { state: string } | null } }> };
}

export async function probeRepo(client: GithubClient, repo: string, last: ProbeState, opts: { prs: boolean }): Promise<Probed> {
  const page = await client.conditional<unknown[]>(ISSUES(repo), last.etag);
  const etag = page ? page.etag : last.etag;
  const prs = opts.prs ? await openPrsPrint(client, repo) : last.prs;

  const first = last.etag === null && last.prs === null;
  const issuesMoved = page !== null && last.etag !== null && etag !== last.etag;
  const prsMoved = opts.prs && last.prs !== null && prs !== last.prs;

  return { changed: !first && (issuesMoved || prsMoved), next: { etag, prs } };
}

// ronin's open PRs, in a line each: what the planner waits on in them.
async function openPrsPrint(client: GithubClient, repo: string): Promise<string> {
  const [owner, name] = repo.split('/');
  const data = await client.graphql<{ repository: { pullRequests: { nodes: PrNode[] } } }>(OPEN_PRS, { owner, name, first: 100, states: ['OPEN'] });

  return data.repository.pullRequests.nodes
    .filter((pr) => pr.headRefName.startsWith('ronin/'))
    .map((pr) => [pr.number, pr.headRefOid, pr.commits.nodes[0]?.commit.statusCheckRollup?.state ?? '', pr.reviewDecision ?? '', pr.mergeable ?? ''].join(':'))
    .sort()
    .join('\n');
}
