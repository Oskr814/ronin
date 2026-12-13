import type { ChangeState } from '@platform/db/schema.js';
import type { IdentityRef } from '../contract/common.js';
import type { Check, Review, ReviewDecision } from '../contract/code.js';

// What GithubCode (code.ts) asks GitHub for and how it reads the answer: the
// GraphQL text of a pull request and its mutations, the shapes GitHub answers
// with, and what turns them into the contract's.

const AUTHOR = `login ... on User { databaseId } ... on Bot { databaseId } ... on Mannequin { databaseId }`;

// What ronin reads of a pull request, in one read or in many at once.
export const PULL_REQUEST_FIELDS = `id number title body url state isDraft headRefName headRefOid baseRefName mergeable reviewDecision createdAt updatedAt changedFiles isCrossRepository
  author { ${AUTHOR} }
  autoMergeRequest { enabledBy { ${AUTHOR} } }
  latestReviews(first: 100) { nodes { author { ${AUTHOR} } state body submittedAt commit { oid } } }
  commits(last: 1) {
    nodes {
      commit {
        oid
        statusCheckRollup {
          contexts(first: 100) {
            nodes {
              __typename
              ... on CheckRun { name status conclusion detailsUrl }
              ... on StatusContext { context state targetUrl }
            }
          }
        }
      }
    }
  }`;

export const PULL_REQUEST_QUERY = `query PullRequest($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) { ${PULL_REQUEST_FIELDS} }
  }
}`;

// Several pull requests of a repo in one query (#548), an alias each: pK
// is the number in $nK. The numbers go as variables, never in the text.
export function pullRequestsQuery(count: number): string {
  const vars = Array.from({ length: count }, (_, i) => `, $n${i}: Int!`).join('');
  const fields = Array.from({ length: count }, (_, i) => `p${i}: pullRequest(number: $n${i}) { ${PULL_REQUEST_FIELDS} }`).join('\n    ');

  return `query PullRequestsByNumber($owner: String!, $name: String!${vars}) {
  repository(owner: $owner, name: $name) {
    ${fields}
  }
}`;
}

// How many pull requests go in one query: a page of changedSince, or the
// open changes of a work.
export const PULLS_PER_QUERY = 50;

const pullRequestMutation = (name: string, field: string, extra = '') =>
  `mutation ${name}($pullRequestId: ID!${extra ? `, ${extra}` : ''}) {
  ${field}(input: { pullRequestId: $pullRequestId${extra ? ', mergeMethod: $mergeMethod' : ''} }) { pullRequest { id } }
}`;

export const CONVERT_TO_DRAFT = pullRequestMutation('ConvertPullRequestToDraft', 'convertPullRequestToDraft');
export const MARK_READY = pullRequestMutation('MarkPullRequestReadyForReview', 'markPullRequestReadyForReview');
export const ENABLE_AUTO_MERGE = pullRequestMutation('EnablePullRequestAutoMerge', 'enablePullRequestAutoMerge', '$mergeMethod: PullRequestMergeMethod');
export const DISABLE_AUTO_MERGE = pullRequestMutation('DisablePullRequestAutoMerge', 'disablePullRequestAutoMerge');

export interface ActorNode {
  login: string;
  databaseId?: number;
}

export interface PullRequestNode {
  id: string;
  number: number;
  title: string;
  body: string;
  url: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  isDraft: boolean;
  headRefName: string;
  headRefOid: string;
  baseRefName: string;
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;
  createdAt: string;
  updatedAt: string;
  changedFiles: number;
  isCrossRepository: boolean;
  author: ActorNode | null;
  autoMergeRequest: { enabledBy: ActorNode | null } | null;
  latestReviews: { nodes: { author: ActorNode | null; state: string; body: string; submittedAt: string | null; commit: { oid: string } | null }[] };
  commits: { nodes: { commit: { oid: string; statusCheckRollup: { contexts: { nodes: RollupContext[] } } | null } }[] };
}

type RollupContext =
  | { __typename: 'CheckRun'; name: string; status: string; conclusion: string | null; detailsUrl: string | null }
  | { __typename: 'StatusContext'; context: string; state: string; targetUrl: string | null };

export interface RestPull {
  number: number;
  node_id: string;
  title: string;
  body: string | null;
  state: 'open' | 'closed';
  draft: boolean;
  merged?: boolean;
  // GitHub's word on merging it now: 'blocked' when the base's rules aren't met.
  mergeable_state?: string;
  html_url: string;
  user?: { id: number; login: string } | null;
  head: { ref: string; sha: string };
  base: { ref: string; sha: string };
}

export interface RestComment {
  id: number;
  body: string | null;
  html_url: string;
}

export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

export function stateOf(state: PullRequestNode['state']): ChangeState {
  if (state === 'MERGED') return 'merged';
  if (state === 'CLOSED') return 'closed';

  return 'open';
}

export function identityOf(node: ActorNode | null): IdentityRef | null {
  if (!node) return null;

  return { id: node.databaseId !== undefined ? String(node.databaseId) : node.login, login: node.login };
}

export function checkOf(context: RollupContext): Check {
  if (context.__typename === 'StatusContext') {
    return { name: context.context, state: statusStateOf(context.state), ...(context.targetUrl ? { url: context.targetUrl } : {}) };
  }

  return { name: context.name, state: checkRunStateOf(context.status, context.conclusion), ...(context.detailsUrl ? { url: context.detailsUrl } : {}) };
}

function statusStateOf(state: string): Check['state'] {
  if (state === 'SUCCESS') return 'success';
  if (state === 'FAILURE' || state === 'ERROR') return 'failure';

  return 'pending';
}

function checkRunStateOf(status: string, conclusion: string | null): Check['state'] {
  if (status !== 'COMPLETED') return 'pending';
  if (conclusion === 'SUCCESS' || conclusion === 'NEUTRAL') return 'success';
  if (conclusion === 'SKIPPED') return 'skipped';

  return 'failure';
}

// Only an approval or a request for changes, or a plain comment: dismissed
// and pending reviews don't count.
export function reviewOf(node: PullRequestNode['latestReviews']['nodes'][number]): Review[] {
  const state =
    node.state === 'APPROVED' ? 'approved' : node.state === 'CHANGES_REQUESTED' ? 'changes_requested' : node.state === 'COMMENTED' ? 'commented' : null;
  const author = identityOf(node.author);
  if (!state || !author || !node.submittedAt) return [];

  return [{ author, state, body: node.body, at: new Date(node.submittedAt), commitSha: node.commit?.oid ?? '' }];
}

export function decisionOf(decision: PullRequestNode['reviewDecision']): ReviewDecision | null {
  if (decision === 'APPROVED') return 'approved';
  if (decision === 'CHANGES_REQUESTED') return 'changes_requested';
  if (decision === 'REVIEW_REQUIRED') return 'review_required';

  return null;
}
