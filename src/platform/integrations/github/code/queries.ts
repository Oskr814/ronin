import { PULL_REQUEST_FIELDS, type PullRequestNode } from '../code-nodes.js';

// The GraphQL GithubCode sends for what the dashboard reads and writes of a
// pull request (#970), each with its name (the simulator answers by it,
// simulator/graphql.ts), and the shapes it answers with.

const AUTHOR = `login ... on User { databaseId } ... on Bot { databaseId } ... on Mannequin { databaseId }`;

export const CHANGES_PER_PAGE = 50;

// A repo's pull requests, the last changed first: the filters GitHub takes,
// and what a list shows besides what getChange reads.
export const CHANGES_LIST = `query ChangesList($owner: String!, $name: String!, $states: [PullRequestState!], $base: String, $head: String, $first: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: $states, baseRefName: $base, headRefName: $head, first: $first, after: $after, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes {
        ${PULL_REQUEST_FIELDS}
        closingIssuesReferences(first: 20) { nodes { number repository { nameWithOwner } } }
        mergeCommit { oid }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

// What each pull request says of itself (#1292), in the states asked for, or in any.
export const CHANGE_TEXTS = `query ChangeTexts($owner: String!, $name: String!, $states: [PullRequestState!], $first: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(first: $first, after: $after, states: $states, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes {
        number title body url state isDraft headRefName headRefOid createdAt updatedAt
        author { ${AUTHOR} }
        closingIssuesReferences(first: 20) { nodes { number repository { nameWithOwner } } }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

export type TextNode = Pick<
  PullRequestNode,
  'number' | 'title' | 'body' | 'url' | 'state' | 'isDraft' | 'headRefName' | 'headRefOid' | 'createdAt' | 'updatedAt' | 'author'
> & { closingIssuesReferences: { nodes: Array<{ number: number; repository: { nameWithOwner: string } }> } };

export interface ListedNode extends PullRequestNode {
  closingIssuesReferences: { nodes: Array<{ number: number; repository: { nameWithOwner: string } }> };
  mergeCommit: { oid: string } | null;
}

const THREAD_FIELDS = `id isResolved isOutdated path subjectType diffSide line startLine originalLine
  comments(first: 100) {
    nodes { id databaseId author { ${AUTHOR} } body createdAt url state reactionGroups { content reactors { totalCount } } }
  }`;

export const CHANGE_THREADS = `query ChangeThreads($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 50, after: $after) {
        nodes { ${THREAD_FIELDS} }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`;

// The person's own pending review, and every thread with their pending
// comments in it (someone else's never show).
export const PENDING_REVIEW = `query PendingReview($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      id headRefOid
      reviews(states: PENDING, first: 10) { nodes { id databaseId viewerDidAuthor } }
      reviewThreads(first: 50, after: $after) {
        nodes { ${THREAD_FIELDS} }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`;

export interface ThreadNode {
  id: string;
  isResolved: boolean;
  isOutdated: boolean;
  path: string;
  subjectType: 'LINE' | 'FILE';
  diffSide: 'LEFT' | 'RIGHT';
  line: number | null;
  startLine: number | null;
  originalLine: number | null;
  comments: {
    nodes: Array<{
      id: string;
      databaseId: number;
      author: { login: string; databaseId?: number } | null;
      body: string;
      createdAt: string;
      url: string;
      state: 'PENDING' | 'SUBMITTED';
      reactionGroups: Array<{ content: string; reactors: { totalCount: number } }> | null;
    }>;
  };
}

export interface Connection<T> {
  nodes: T[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}

export interface PendingReviewData {
  repository: {
    pullRequest: {
      id: string;
      headRefOid: string;
      reviews: { nodes: Array<{ id: string; databaseId: number; viewerDidAuthor: boolean }> };
      reviewThreads: Connection<ThreadNode>;
    } | null;
  } | null;
}

export const VIEWED_FILES = `query ViewedFiles($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      files(first: 100, after: $after) {
        nodes { path viewerViewedState }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}`;

export const ADD_REVIEW = `mutation AddPullRequestReview($pullRequestId: ID!, $commit: GitObjectID!) {
  addPullRequestReview(input: { pullRequestId: $pullRequestId, commitOID: $commit }) { pullRequestReview { id databaseId } }
}`;

export const ADD_REVIEW_THREAD = `mutation AddPullRequestReviewThread($input: AddPullRequestReviewThreadInput!) {
  addPullRequestReviewThread(input: $input) { thread { id comments(first: 1) { nodes { databaseId url } } } }
}`;

export const ADD_THREAD_REPLY = `mutation AddPullRequestReviewThreadReply($thread: ID!, $body: String!, $review: ID) {
  addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $thread, body: $body, pullRequestReviewId: $review }) { comment { databaseId url } }
}`;

export const UPDATE_REVIEW_COMMENT = `mutation UpdatePullRequestReviewComment($id: ID!, $body: String!) {
  updatePullRequestReviewComment(input: { pullRequestReviewCommentId: $id, body: $body }) { pullRequestReviewComment { id } }
}`;

export const DELETE_REVIEW_COMMENT = `mutation DeletePullRequestReviewComment($id: ID!) {
  deletePullRequestReviewComment(input: { id: $id }) { clientMutationId }
}`;

export const SUBMIT_REVIEW = `mutation SubmitPullRequestReview($id: ID!, $event: PullRequestReviewEvent!, $body: String) {
  submitPullRequestReview(input: { pullRequestReviewId: $id, event: $event, body: $body }) { pullRequestReview { databaseId url } }
}`;

export const DELETE_REVIEW = `mutation DeletePullRequestReview($id: ID!) {
  deletePullRequestReview(input: { pullRequestReviewId: $id }) { clientMutationId }
}`;

const threadMutation = (name: string, field: string) => `mutation ${name}($id: ID!) {
  ${field}(input: { threadId: $id }) { thread { id isResolved } }
}`;

export const RESOLVE_THREAD = threadMutation('ResolveReviewThread', 'resolveReviewThread');
export const UNRESOLVE_THREAD = threadMutation('UnresolveReviewThread', 'unresolveReviewThread');

const viewedMutation = (name: string, field: string) => `mutation ${name}($pullRequestId: ID!, $path: String!) {
  ${field}(input: { pullRequestId: $pullRequestId, path: $path }) { clientMutationId }
}`;

export const MARK_VIEWED = viewedMutation('MarkFileAsViewed', 'markFileAsViewed');
export const UNMARK_VIEWED = viewedMutation('UnmarkFileAsViewed', 'unmarkFileAsViewed');
