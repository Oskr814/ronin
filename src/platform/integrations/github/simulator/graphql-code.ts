import { connection, itemOf, operation, pullById, repoOf, str, type GraphqlContext } from './graphql.js';
import { actorNode, iso, pullNode, reviewCommentUrl, WEB } from './json.js';
import {
  SimGraphqlError,
  SimHttpError,
  type SimItem,
  type SimPull,
  type SimReview,
  type SimReviewComment,
  type SimReviewState,
  type SimThread,
} from './state.js';
import {
  addReply,
  addThread,
  deleteReviewComment,
  dropReview,
  findReviewComment,
  findThread,
  isOutdated,
  pendingReviewOf,
  setViewed,
  startReview,
  viewedStates,
  visibleComments,
} from './threads.js';

// The GraphQL of what the dashboard reads and writes of a pull request
// (#1018, github/code/*.ts), joined to graphql.ts's operations:
//
//   BranchesList($owner, $name, $query?, $first, $after?, $exact, $quick)
//       → { repository: { exact?, refs } }, alphabetical, each with its open pull request
//   ChangesList($owner, $name, $states?, $base?, $head?, $first, $after?)
//       → { repository: { pullRequests } }, the last updated first
//   ChangeThreads / PendingReview($owner, $name, $number, $after?)
//       → the threads the viewer sees (theirs pending too); PendingReview
//         adds the viewer's pending review
//   ResolveReviewThread / UnresolveReviewThread($id)
//   AddPullRequestReviewThreadReply($thread, $body, $review?)
//   AddPullRequestReview($pullRequestId, $commit)
//   AddPullRequestReviewThread($input)
//   UpdatePullRequestReviewComment($id, $body) / DeletePullRequestReviewComment($id)
//   SubmitPullRequestReview($id, $event, $body?) / DeletePullRequestReview($id)
//   ViewedFiles($owner, $name, $number, $after?)
//   MarkFileAsViewed / UnmarkFileAsViewed($pullRequestId, $path)

type Pull = SimItem & { pull: SimPull };

const REACTION_GROUPS: Array<[string, string]> = [
  ['THUMBS_UP', '+1'],
  ['THUMBS_DOWN', '-1'],
  ['LAUGH', 'laugh'],
  ['HOORAY', 'hooray'],
  ['CONFUSED', 'confused'],
  ['HEART', 'heart'],
  ['ROCKET', 'rocket'],
  ['EYES', 'eyes'],
];

const EVENTS: Record<string, Exclude<SimReviewState, 'PENDING' | 'DISMISSED'>> = {
  APPROVE: 'APPROVED',
  REQUEST_CHANGES: 'CHANGES_REQUESTED',
  COMMENT: 'COMMENTED',
};

// A pull request's closing keywords (Closes #12, fixes #3…) of its own repo's issues.
export function closingIssues(ctx: GraphqlContext, item: SimItem) {
  const repo = ctx.sim.repo(item.repo);
  const numbers = [...item.body.matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)/gi)].map((m) => Number(m[1]));
  const issues = [...new Set(numbers)].filter((n) => {
    const issue = repo.items.get(n);

    return issue !== undefined && !issue.pull;
  });

  return { nodes: issues.map((number) => ({ number, repository: { nameWithOwner: repo.fullName } })) };
}

// What fails as a REST validation answers as GraphQL does: a 200 with the error.
function asGraphql<T>(field: string, run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (!(error instanceof SimHttpError)) throw error;

    const details = (error.errors ?? []).map((e) => (e as { message?: string; field?: string }).message ?? (e as { field?: string }).field);
    const type = error.status === 404 ? 'NOT_FOUND' : error.status === 403 ? 'FORBIDDEN' : 'UNPROCESSABLE';

    throw new SimGraphqlError(type, [error.message, ...details].filter(Boolean).join(': '), [field]);
  }
}

function mustWrite(ctx: GraphqlContext, field: string): void {
  if (ctx.viewer.permission !== 'write') throw new SimGraphqlError('FORBIDDEN', 'Resource not accessible by personal access token', [field]);
}

function notFound(id: string, field: string): SimGraphqlError {
  return new SimGraphqlError('NOT_FOUND', `Could not resolve to a node with the global id of '${id}'`, [field]);
}

function commentNode(item: Pull, c: SimReviewComment) {
  return {
    id: c.nodeId,
    databaseId: c.id,
    author: actorNode(c.user),
    body: c.body,
    createdAt: iso(c.createdAt),
    url: reviewCommentUrl(item, c),
    state: c.pending ? 'PENDING' : 'SUBMITTED',
    reactionGroups: REACTION_GROUPS.map(([content, rest]) => ({ content, reactors: { totalCount: c.reactions.filter((r) => r.content === rest).length } })),
  };
}

function threadNode(ctx: GraphqlContext, item: Pull, thread: SimThread) {
  const outdated = isOutdated(ctx.sim, item, thread);

  return {
    id: thread.nodeId,
    isResolved: thread.resolved,
    isOutdated: outdated,
    path: thread.path,
    subjectType: thread.subjectType,
    diffSide: thread.side,
    line: outdated ? null : thread.line,
    startLine: outdated ? null : thread.startLine,
    originalLine: thread.line,
    originalStartLine: thread.startLine,
    comments: { nodes: visibleComments(thread, ctx.viewer).map((c) => commentNode(item, c)) },
  };
}

function threadsOf(ctx: GraphqlContext, item: Pull) {
  const seen = item.pull.threads.filter((t) => visibleComments(t, ctx.viewer).length > 0);
  const page = connection(seen, ctx);

  return { ...page, nodes: page.nodes.map((t) => threadNode(ctx, item, t)) };
}

function pullOfNumber(ctx: GraphqlContext): Pull {
  return itemOf(ctx, 'pullRequest') as Pull;
}

function reviewById(ctx: GraphqlContext, id: string, field: string): { item: Pull; review: SimReview } {
  for (const repo of ctx.sim.repos.values()) {
    for (const item of repo.items.values()) {
      const review = item.pull?.reviews.find((r) => r.nodeId === id);
      if (review) return { item: item as Pull, review };
    }
  }

  throw notFound(id, field);
}

function ownPending(ctx: GraphqlContext, field: string, name = 'id'): { item: Pull; review: SimReview } {
  const found = reviewById(ctx, str(ctx, name), field);
  if (found.review.user.login !== ctx.viewer.login || found.review.state !== 'PENDING') throw notFound(found.review.nodeId, field);

  return found;
}

function ownComment(ctx: GraphqlContext, field: string): { item: Pull; comment: SimReviewComment } {
  const id = str(ctx, 'id');
  const found = findReviewComment(ctx.sim, { nodeId: id });
  if (!found || (found.comment.pending && found.comment.user.login !== ctx.viewer.login)) throw notFound(id, field);
  if (found.comment.user.login !== ctx.viewer.login) throw new SimGraphqlError('FORBIDDEN', 'Viewer did not author this comment', [field]);

  return found;
}

// ── Lists ──

operation('BranchesList', (ctx) => {
  const fullName = repoOf(ctx);
  const repo = ctx.sim.repo(fullName);
  const query = typeof ctx.variables.query === 'string' ? ctx.variables.query.toLowerCase() : '';
  const names = [...repo.branches.keys()].filter((b) => b.toLowerCase().includes(query)).sort();
  const page = connection(names, ctx);

  const nodeOf = (name: string) => {
    const open = [...repo.items.values()].find((i) => i.pull?.head === name && i.state === 'open');

    return {
      name,
      target: { committedDate: ctx.sim.git?.commitOf(fullName, repo.branches.get(name)!)?.committer.date ?? null },
      associatedPullRequests: { nodes: open ? [{ number: open.number, title: open.title }] : [] },
    };
  };
  const exact = String(ctx.variables.exact ?? '').replace(/^refs\/heads\//, '');

  return {
    repository: {
      ...(ctx.variables.quick ? { exact: repo.branches.has(exact) ? nodeOf(exact) : null } : {}),
      refs: { ...page, nodes: page.nodes.map(nodeOf) },
    },
  };
});

operation('ChangesList', (ctx) => {
  const fullName = repoOf(ctx);
  const states = Array.isArray(ctx.variables.states) ? (ctx.variables.states as string[]) : null;
  const { base, head } = ctx.variables;
  const pulls = [...ctx.sim.repo(fullName).items.values()]
    .filter((i): i is Pull => i.pull !== null)
    .filter((i) => !states || states.includes(i.pull.merged ? 'MERGED' : i.state.toUpperCase()))
    .filter((i) => typeof base !== 'string' || i.pull.base === base)
    .filter((i) => typeof head !== 'string' || i.pull.head === head)
    .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || b.number - a.number);
  const page = connection(pulls, ctx);
  const nodes = page.nodes.map((i) => ({
    ...pullNode(ctx.sim, i),
    closingIssuesReferences: closingIssues(ctx, i),
    mergeCommit: i.pull.mergeCommitSha ? { oid: i.pull.mergeCommitSha } : null,
  }));

  return { repository: { pullRequests: { ...page, nodes } } };
});

// What each says of itself, in the states asked for, or in any (#1292).
operation('ChangeTexts', (ctx) => {
  const states = Array.isArray(ctx.variables.states) ? (ctx.variables.states as string[]) : null;
  const pulls = [...ctx.sim.repo(repoOf(ctx)).items.values()]
    .filter((i): i is Pull => i.pull !== null)
    .filter((i) => !states || states.includes(i.pull.merged ? 'MERGED' : i.state.toUpperCase()))
    .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || b.number - a.number);
  const page = connection(pulls, ctx);

  return {
    repository: { pullRequests: { ...page, nodes: page.nodes.map((i) => ({ ...pullNode(ctx.sim, i), closingIssuesReferences: closingIssues(ctx, i) })) } },
  };
});

// ── Threads ──

operation('ChangeThreads', (ctx) => ({ repository: { pullRequest: { reviewThreads: threadsOf(ctx, pullOfNumber(ctx)) } } }));

for (const [name, field, resolved] of [
  ['ResolveReviewThread', 'resolveReviewThread', true],
  ['UnresolveReviewThread', 'unresolveReviewThread', false],
] as const) {
  operation(name, (ctx) => {
    const id = str(ctx, 'id');
    const found = findThread(ctx.sim, id);
    if (!found) throw notFound(id, field);
    mustWrite(ctx, field);

    if (found.thread.resolved !== resolved) {
      found.thread.resolved = resolved;
      ctx.sim.touch(found.item);
    }

    return { [field]: { thread: { id, isResolved: resolved } } };
  });
}

operation('AddPullRequestReviewThreadReply', (ctx) => {
  const field = 'addPullRequestReviewThreadReply';
  const id = str(ctx, 'thread');
  const found = findThread(ctx.sim, id);
  if (!found) throw notFound(id, field);
  mustWrite(ctx, field);

  const reviewId = typeof ctx.variables.review === 'string' ? ownPending(ctx, field, 'review').review.id : null;
  const comment = asGraphql(field, () => addReply(ctx.sim, found.item, found.thread, ctx.viewer, String(ctx.variables.body ?? ''), reviewId));

  return { [field]: { comment: { id: comment.nodeId, databaseId: comment.id, url: reviewCommentUrl(found.item, comment) } } };
});

// ── The person's pending review ──

operation('PendingReview', (ctx) => {
  const item = pullOfNumber(ctx);
  const pending = pendingReviewOf(item, ctx.viewer);

  return {
    repository: {
      pullRequest: {
        id: item.nodeId,
        headRefOid: item.pull.headSha,
        reviews: { nodes: pending ? [{ id: pending.nodeId, databaseId: pending.id, viewerDidAuthor: true }] : [] },
        reviewThreads: threadsOf(ctx, item),
      },
    },
  };
});

operation('AddPullRequestReview', (ctx) => {
  const field = 'addPullRequestReview';
  const item = pullById(ctx, field);
  const review = asGraphql(field, () =>
    startReview(ctx.sim, item, ctx.viewer, typeof ctx.variables.commit === 'string' ? ctx.variables.commit : item.pull.headSha),
  );

  return { [field]: { pullRequestReview: { id: review.nodeId, databaseId: review.id } } };
});

operation('AddPullRequestReviewThread', (ctx) => {
  const field = 'addPullRequestReviewThread';
  const input = (ctx.variables.input ?? {}) as Record<string, unknown>;
  const { item, review } = ownPending({ ...ctx, variables: input }, field, 'pullRequestReviewId');
  const file = input.subjectType === 'FILE';
  mustWrite(ctx, field);

  const comment = asGraphql(field, () =>
    addThread(ctx.sim, item, ctx.viewer, {
      body: String(input.body ?? ''),
      path: String(input.path ?? ''),
      line: file ? null : Number(input.line),
      startLine: file || typeof input.startLine !== 'number' ? null : input.startLine,
      side: input.side === 'LEFT' ? 'LEFT' : 'RIGHT',
      commitId: review.commitId,
      reviewId: review.id,
    }),
  );
  const thread = item.pull.threads.find((t) => t.id === comment.threadId)!;

  return { [field]: { thread: { id: thread.nodeId, comments: { nodes: [{ databaseId: comment.id, url: reviewCommentUrl(item, comment) }] } } } };
});

operation('UpdatePullRequestReviewComment', (ctx) => {
  const field = 'updatePullRequestReviewComment';
  const { item, comment } = ownComment(ctx, field);

  comment.body = String(ctx.variables.body ?? '');
  comment.updatedAt = ctx.sim.now();
  if (!comment.pending) ctx.sim.touch(item);

  return { [field]: { pullRequestReviewComment: { id: comment.nodeId } } };
});

operation('DeletePullRequestReviewComment', (ctx) => {
  const field = 'deletePullRequestReviewComment';
  const { item, comment } = ownComment(ctx, field);

  deleteReviewComment(item, comment);
  if (!comment.pending) ctx.sim.touch(item);

  return { [field]: { clientMutationId: null } };
});

operation('SubmitPullRequestReview', (ctx) => {
  const field = 'submitPullRequestReview';
  const { item, review } = ownPending(ctx, field);
  const state = EVENTS[str(ctx, 'event')];
  if (!state) throw new SimGraphqlError('INVALID', `Variable $event of type PullRequestReviewEvent! was provided invalid value`, [field]);

  asGraphql(field, () => ctx.sim.submitReview(item, review, state, typeof ctx.variables.body === 'string' ? ctx.variables.body : ''));

  return { [field]: { pullRequestReview: { databaseId: review.id, url: `${WEB}/${item.repo}/pull/${item.number}#pullrequestreview-${review.id}` } } };
});

operation('DeletePullRequestReview', (ctx) => {
  const field = 'deletePullRequestReview';
  const { item, review } = ownPending(ctx, field);

  dropReview(item, review);

  return { [field]: { clientMutationId: null } };
});

// ── Viewed files ──

operation('ViewedFiles', (ctx) => {
  const item = pullOfNumber(ctx);

  return { repository: { pullRequest: { files: connection(viewedStates(ctx.sim, item, ctx.viewer), ctx) } } };
});

for (const [name, field, viewed] of [
  ['MarkFileAsViewed', 'markFileAsViewed', true],
  ['UnmarkFileAsViewed', 'unmarkFileAsViewed', false],
] as const) {
  operation(name, (ctx) => {
    setViewed(pullById(ctx, field), ctx.viewer, str(ctx, 'path'), viewed);

    return { [field]: { clientMutationId: null } };
  });
}
