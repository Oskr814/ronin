import type { GithubClient } from './client.js';
import { roninBranchOf } from '@platform/git/ronin-branch.js';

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
//   merges. One point of the 5000 an hour. The PRs linked by hand to an
//   issue (#945) go in the same print, though their branch isn't ronin's:
//   a push from the person's own machine moves them (#955).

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
  // What changed, as far as the probe can tell: the issue or PR at the top
  // of the first page, and ronin's PRs whose line moved. For the dashboard,
  // which reads them again (#641); the tick looks at the whole repo anyway.
  numbers: number[];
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

export async function probeRepo(client: GithubClient, repo: string, last: ProbeState, opts: { prs: boolean; linked?: number[] }): Promise<Probed> {
  const page = await client.conditional<Array<{ number?: number }>>(ISSUES(repo), last.etag);
  const etag = page ? page.etag : last.etag;
  const prs = opts.prs ? await openPrsPrint(client, repo, new Set(opts.linked ?? [])) : last.prs;

  const first = last.etag === null && last.prs === null;
  const issuesMoved = page !== null && last.etag !== null && etag !== last.etag;
  const prsMoved = opts.prs && last.prs !== null && prs !== last.prs;

  const changed = !first && (issuesMoved || prsMoved);
  const top = issuesMoved && page ? page.data.flatMap((item) => (typeof item.number === 'number' ? [item.number] : [])) : [];
  const moved = prsMoved ? movedPrs(last.prs ?? '', prs ?? '') : [];
  const numbers = changed ? [...new Set([...top, ...moved])].sort((a, b) => a - b) : [];

  return { changed, numbers, next: { etag, prs } };
}

// The PRs whose line isn't the same in both prints: changed, opened or gone.
function movedPrs(before: string, after: string): number[] {
  const lines = (print: string) => new Set(print.split('\n').filter(Boolean));
  const was = lines(before);
  const is = lines(after);
  const differ = [...[...was].filter((line) => !is.has(line)), ...[...is].filter((line) => !was.has(line))];

  return differ.map((line) => Number(line.split(':')[0]));
}

// ronin's open PRs and the linked ones, in a line each: what the planner
// waits on in them.
async function openPrsPrint(client: GithubClient, repo: string, linked: Set<number>): Promise<string> {
  const [owner, name] = repo.split('/');
  const data = await client.graphql<{ repository: { pullRequests: { nodes: PrNode[] } } }>(OPEN_PRS, { owner, name, first: 100, states: ['OPEN'] });

  return data.repository.pullRequests.nodes
    .filter((pr) => roninBranchOf(pr.headRefName, repo).startsWith('ronin/') || linked.has(pr.number))
    .map((pr) => [pr.number, pr.headRefOid, pr.commits.nodes[0]?.commit.statusCheckRollup?.state ?? '', pr.reviewDecision ?? '', pr.mergeable ?? ''].join(':'))
    .sort()
    .join('\n');
}
