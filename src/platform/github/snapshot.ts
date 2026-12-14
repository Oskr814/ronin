import { activeRepo } from '../agents/repo-context.js';
import { log } from '../logger.js';
import { inGithubMemo, memoized, remember } from './run-memo.js';
import { parseRepo } from './rest.js';
import { PR_JSON_FIELDS, type PullRequestStatus, type RawPr, type RollupEntry, checkOutcome, toPullRequestStatuses } from './checks.js';
import { gh, ghApi } from './gh-call.js';
import type { TrackingIssue } from './issues.js';
import { roninBranchOf } from '../git/ronin-branch.js';

// Every open PR must fit in one page — gh pr list defaults to 30 results, far
// below what a page of results returns once several specs are in flight at
// once. No config knob: there's no legitimate reason to tune this per
// environment, only room to raise it if the warning below ever fires.
export const PR_LIST_LIMIT = 300;

// Every open PR with the fields `fields` asks for. Inside a tick's run
// (withGithubMemo, run-memo.ts) the lists below share one read with all
// their fields, instead of one read each (#370); anywhere else, each asks
// for only its own. Whoever gets them maps or filters them, never changes
// them: in a run they're shared.
const OPEN_PR_FIELDS = `${PR_JSON_FIELDS},labels,author,isCrossRepository`;

export function listOpenPrs<T>(fields: string): Promise<T[]> {
  return inGithubMemo() ? memoized('open-prs', () => readOpenPrs<T>(OPEN_PR_FIELDS)) : readOpenPrs<T>(fields);
}

// Its own name, for the measurement by operation (timing.ts's githubCaller).
async function readOpenPrs<T>(fields: string): Promise<T[]> {
  return JSON.parse(await gh(['pr', 'list', '--state', 'open', '--limit', String(PR_LIST_LIMIT), '--json', fields])) as T[];
}

// gh lists 30 without --limit, and a list cut short loses its tail with no
// warning: every list of open issues or PRs passes one.
export const ISSUE_LIST_LIMIT = 1000;

// Single batched read behind tick()'s whole per-issue loop, replacing what
// used to be one `gh pr list` + one `gh pr view` per PR per issue — see
// docs/superpowers/specs/2026-08-01-pr-list-batching-design.md. Filters
// client-side to ronin's own branches (`ronin/<issue>/slice-N` — see
// stack.ts's sliceBranch) since PRODUCT_REPO also carries ordinary human PRs
// under the same `--state open`. A branch the repository's rules renamed
// (#991) is ronin's too.
export async function listAllOpenRoninPrs(): Promise<PullRequestStatus[]> {
  const raw = (await listOpenPrs<RawPr>(PR_JSON_FIELDS)).filter((pr) => roninBranchOf(pr.headRefName).startsWith('ronin/'));
  if (raw.length === PR_LIST_LIMIT) {
    log.error(`listAllOpenRoninPrs: alcanzó el límite de ${PR_LIST_LIMIT} — puede haber pull requests no traídos, subir PR_LIST_LIMIT`);
  }
  return toPullRequestStatuses(raw);
}

// --- for the dashboard (#65): the whole repo in two reads ---

const ISSUES_WITH_LABEL_QUERY = `
query($owner: String!, $repo: String!, $label: String!, $states: [IssueState!], $after: String) {
  repository(owner: $owner, name: $repo) {
    issues(states: $states, labels: [$label], first: 100, after: $after, orderBy: { field: CREATED_AT, direction: DESC }) {
      nodes { number title url body labels(first: 50) { nodes { name } } }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

const ISSUES_WITH_LABEL_LIMIT = 200;

// The issues with a label, newest first, with their bodies. GraphQL, not
// `gh issue list --label`: with a label, this gh searches, and the search
// lags behind — an issue just closed from the dashboard stayed listed as
// open for a while after its PR showed closed, and the tick could miss an
// issue just labeled or take one just closed.
export async function issuesByLabel(label: string, state: 'open' | 'closed'): Promise<Array<TrackingIssue & { body: string }>> {
  const { owner, name: repo } = parseRepo(activeRepo().productRepo);
  type Raw = {
    data: {
      repository: {
        issues: {
          nodes: Array<{ number: number; title: string; url: string; body: string | null; labels: { nodes: Array<{ name: string }> } }>;
          pageInfo: { hasNextPage: boolean; endCursor: string | null };
        };
      };
    };
  };
  const issues: Array<TrackingIssue & { body: string }> = [];
  let after: string | null = null;
  do {
    const raw = JSON.parse(
      await ghApi([
        'api',
        'graphql',
        '-f',
        `query=${ISSUES_WITH_LABEL_QUERY}`,
        '-f',
        `owner=${owner}`,
        '-f',
        `repo=${repo}`,
        '-f',
        `label=${label}`,
        '-f',
        `states[]=${state.toUpperCase()}`,
        ...(after ? ['-f', `after=${after}`] : []),
      ]),
    ) as Raw;
    const page = raw.data.repository.issues;
    issues.push(
      ...page.nodes.map((issue) => ({
        number: issue.number,
        title: issue.title,
        url: issue.url,
        labels: issue.labels.nodes.map((l) => l.name),
        body: issue.body ?? '',
      })),
    );
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after && issues.length < ISSUES_WITH_LABEL_LIMIT);
  if (issues.length >= ISSUES_WITH_LABEL_LIMIT)
    log.error(`issuesByLabel: alcanzó el límite de ${ISSUES_WITH_LABEL_LIMIT} issues con ${label} — puede haber issues no traídos`);
  // In a tick's run, what came here is what getIssueBody and getIssueLabels
  // would read next (#370). Labels only when they all came (labels(first: 50)).
  for (const issue of issues) {
    remember(`issue-body-${issue.number}`, issue.body);
    if (issue.labels.length < 50) remember(`issue-labels-${issue.number}`, issue.labels);
  }
  return issues.slice(0, ISSUES_WITH_LABEL_LIMIT);
}

export interface OpenPr {
  number: number;
  title: string;
  url: string;
  author: string;
  isDraft: boolean;
  headRefName: string;
  baseRefName: string;
  reviewDecision: PullRequestStatus['reviewDecision'];
  checks: Array<{ name: string; outcome: 'passed' | 'pending' | 'failed' }>;
  mergeable?: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  // Its head commit: what the internal review ran on, or failed on (#491).
  headRefOid?: string;
}

// Every open PR — ronin's and everyone else's — with its checks one by one.
export async function listOpenPrsWithChecks(): Promise<OpenPr[]> {
  const stdout = await gh([
    'pr',
    'list',
    '--state',
    'open',
    '--limit',
    String(PR_LIST_LIMIT),
    '--json',
    'number,title,url,author,isDraft,headRefName,headRefOid,baseRefName,reviewDecision,statusCheckRollup,mergeable',
  ]);
  type Raw = {
    number: number;
    title: string;
    url: string;
    author: { login: string } | null;
    isDraft: boolean;
    headRefName: string;
    headRefOid?: string;
    baseRefName: string;
    reviewDecision: PullRequestStatus['reviewDecision'] | null;
    statusCheckRollup: Array<RollupEntry & { name?: string }>;
    mergeable?: OpenPr['mergeable'];
  };
  return (JSON.parse(stdout) as Raw[]).map((pr) => ({
    number: pr.number,
    title: pr.title,
    url: pr.url,
    author: pr.author?.login ?? '',
    isDraft: pr.isDraft,
    headRefName: pr.headRefName,
    baseRefName: pr.baseRefName,
    reviewDecision: pr.reviewDecision ?? '',
    checks: (pr.statusCheckRollup ?? []).map((c) => ({ name: c.name ?? c.context ?? '?', outcome: checkOutcome(c) })),
    ...(pr.mergeable ? { mergeable: pr.mergeable } : {}),
    ...(pr.headRefOid ? { headRefOid: pr.headRefOid } : {}),
  }));
}

export interface OpenIssue {
  number: number;
  title: string;
  url: string;
  labels: string[];
}

// Every open issue of the repo, ronin's or not: what the dashboard's search
// looks through (#100).
export async function listOpenIssues(): Promise<OpenIssue[]> {
  const stdout = await gh(['issue', 'list', '--state', 'open', '--limit', '500', '--json', 'number,title,url,labels']);
  return (JSON.parse(stdout) as Array<{ number: number; title: string; url: string; labels: Array<{ name: string }> }>).map((issue) => ({
    number: issue.number,
    title: issue.title,
    url: issue.url,
    labels: issue.labels.map((l) => l.name),
  }));
}

const CLOSING_ISSUES_QUERY = `
query($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) {
    pullRequests(states: OPEN, first: 100, orderBy: { field: CREATED_AT, direction: DESC }) {
      nodes { number closingIssuesReferences(first: 5) { nodes { number } } }
    }
  }
}`;

// The issues each open PR closes ("Closes #N", or linked by hand), by PR
// number. GraphQL: this gh's `pr list` doesn't know closingIssuesReferences.
export async function listPrClosingIssues(): Promise<Record<number, number[]>> {
  const { owner, name: repo } = parseRepo(activeRepo().productRepo);
  type Raw = { data: { repository: { pullRequests: { nodes: Array<{ number: number; closingIssuesReferences: { nodes: Array<{ number: number }> } }> } } } };
  const raw = JSON.parse(await ghApi(['api', 'graphql', '-f', `query=${CLOSING_ISSUES_QUERY}`, '-f', `owner=${owner}`, '-f', `repo=${repo}`])) as Raw;
  return Object.fromEntries(raw.data.repository.pullRequests.nodes.map((pr) => [pr.number, pr.closingIssuesReferences.nodes.map((i) => i.number)]));
}

// How an issue or PR stands on GitHub, as GitHub draws it (#129): open (a PR
// maybe a draft), an issue closed as completed or not planned, a PR merged
// or closed without merging.
export type GithubState = 'open' | 'draft' | 'completed' | 'not_planned' | 'merged' | 'closed';

const RECENTLY_CLOSED_QUERY = `
query($owner: String!, $repo: String!) {
  repository(owner: $owner, name: $repo) {
    issues(states: CLOSED, first: 100, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes {
        number title stateReason
        timelineItems(itemTypes: [CLOSED_EVENT], last: 1) { nodes { ... on ClosedEvent { closer { ... on PullRequest { number } } } } }
        closedByPullRequestsReferences(first: 5, includeClosedPrs: true) { nodes { number state } }
      }
    }
    pullRequests(states: [CLOSED, MERGED], first: 100, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { number title state } }
  }
}`;

export function closedState(kind: 'issue' | 'pr', state: string, stateReason?: string | null): GithubState {
  if (kind === 'pr') return state === 'MERGED' ? 'merged' : 'closed';
  return stateReason === 'NOT_PLANNED' ? 'not_planned' : 'completed';
}

// The last 100 issues and PRs closed (by latest update), each with how it
// closed: what the dashboard lists that isn't open anymore is what ronin
// worked on lately. GraphQL: the runner's gh (2.45) has no stateReason.
// With their titles, and the PR that closed each issue (the one whose merge
// closed it, or else a merged PR that said it closes it), so a closed
// issue's page keeps its title and its PR.
export interface RecentlyClosed {
  states: Record<number, GithubState>;
  titles: Record<number, string>;
  closedBy: Record<number, number>;
}

export async function listRecentlyClosed(): Promise<RecentlyClosed> {
  const { owner, name: repo } = parseRepo(activeRepo().productRepo);
  type RawIssue = {
    number: number;
    title: string;
    stateReason: string | null;
    timelineItems?: { nodes: Array<{ closer?: { number?: number } | null }> };
    closedByPullRequestsReferences?: { nodes: Array<{ number: number; state: string }> };
  };
  type Raw = { data: { repository: { issues: { nodes: RawIssue[] }; pullRequests: { nodes: Array<{ number: number; title: string; state: string }> } } } };
  const raw = JSON.parse(await ghApi(['api', 'graphql', '-f', `query=${RECENTLY_CLOSED_QUERY}`, '-f', `owner=${owner}`, '-f', `repo=${repo}`])) as Raw;
  const { issues, pullRequests } = raw.data.repository;
  const closer = (i: RawIssue) =>
    i.timelineItems?.nodes.at(-1)?.closer?.number ?? i.closedByPullRequestsReferences?.nodes.filter((pr) => pr.state === 'MERGED').at(-1)?.number;
  return {
    states: Object.fromEntries([
      ...issues.nodes.map((i) => [i.number, closedState('issue', 'CLOSED', i.stateReason)] as const),
      ...pullRequests.nodes.map((p) => [p.number, closedState('pr', p.state)] as const),
    ]),
    titles: Object.fromEntries([...issues.nodes, ...pullRequests.nodes].map((x) => [x.number, x.title])),
    closedBy: Object.fromEntries(
      issues.nodes.flatMap((i) => {
        const pr = closer(i);
        return pr !== undefined ? [[i.number, pr]] : [];
      }),
    ),
  };
}

// Whether #number is an issue or a PR, open or closed; null if the repo has
// neither. For opening by number something the dashboard doesn't list.
export async function itemKindOf(number: number): Promise<'issue' | 'pr' | null> {
  try {
    const raw = JSON.parse(await ghApi(['api', `repos/${activeRepo().productRepo}/issues/${number}`])) as { pull_request?: unknown };
    return raw.pull_request ? 'pr' : 'issue';
  } catch (error) {
    if (/HTTP 404|HTTP 410/.test((error as Error).message)) return null;
    throw error;
  }
}
