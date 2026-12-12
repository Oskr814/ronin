import { connection, itemOf, operations, pullById, repoOf, str, type GraphqlContext } from './graphql.js';
import { iso, pullNode } from './json.js';
import { SimGraphqlError, type SimPullItem, type SimReview, type SimReviewComment, type SimReviewEvent, type SimUser } from './state.js';

// The GraphQL operations of a pull request's content and review (#970), by
// name like those of graphql.ts:
//
//   ChangesList($owner, $name, $states?, $base?, $head?, $first?, $after?)
//       → { repository: { pullRequests } }, the last updated first
//   ChangeThreads($owner, $name, $number, $after?) → { repository: { pullRequest: { reviewThreads } } }
//   PendingReview($owner, $name, $number, $after?)
//       → { repository: { pullRequest: { id, headRefOid, reviews, reviewThreads } } }
//   ViewedFiles($owner, $name, $number, $after?) → { repository: { pullRequest: { files } } }
//   RepoReleases($owner, $repo, $after?) → { repository: { releases } }
//   AddPullRequestReview, AddPullRequestReviewThread, AddPullRequestReviewThreadReply,
//   UpdatePullRequestReviewComment, DeletePullRequestReviewComment,
//   SubmitPullRequestReview, DeletePullRequestReview,
//   ResolveReviewThread, UnresolveReviewThread, MarkFileAsViewed, UnmarkFileAsViewed
//
// A pending comment shows only to its author.

const WEB = 'https://github.com';

const REACTION_GROUPS: Record<string, string> = {
  '+1': 'THUMBS_UP',
  '-1': 'THUMBS_DOWN',
  laugh: 'LAUGH',
  confused: 'CONFUSED',
  heart: 'HEART',
  hooray: 'HOORAY',
  rocket: 'ROCKET',
  eyes: 'EYES',
};

function commentNode(ctx: GraphqlContext, item: SimPullItem, c: SimReviewComment) {
  return {
    id: c.nodeId,
    databaseId: c.id,
    author: { __typename: c.user.type, login: c.user.login, databaseId: c.user.id },
    body: c.body,
    createdAt: iso(c.createdAt),
    url: `${WEB}/${item.repo}/pull/${item.number}#discussion_r${c.id}`,
    state: ctx.sim.isPending(item, c) ? 'PENDING' : 'SUBMITTED',
    reactionGroups: Object.entries(REACTION_GROUPS).map(([r, content]) => ({
      content,
      reactors: { totalCount: c.reactions.filter((x) => x.content === r).length },
    })),
  };
}

function threadsPage(ctx: GraphqlContext, item: SimPullItem) {
  const page = connection(ctx.sim.threadsOf(item, ctx.viewer), ctx);

  return {
    ...page,
    // An outdated thread has no line in the head any more: only where it was written.
    nodes: page.nodes.map(({ root, comments }) => {
      const outdated = ctx.sim.isOutdated(item, root);

      return {
        id: `PRRT_${root.id}`,
        isResolved: root.resolved,
        isOutdated: outdated,
        path: root.path,
        subjectType: root.subjectType === 'file' ? 'FILE' : 'LINE',
        diffSide: root.side,
        line: outdated ? null : root.line,
        startLine: outdated ? null : root.startLine,
        originalLine: root.line,
        comments: { nodes: comments.map((c) => commentNode(ctx, item, c)) },
      };
    }),
  };
}

const pullOf = (ctx: GraphqlContext) => itemOf(ctx, 'pullRequest') as SimPullItem;

function writer(ctx: GraphqlContext, operation: string): SimUser {
  if (ctx.viewer.permission !== 'write') throw new SimGraphqlError('FORBIDDEN', 'Resource not accessible by personal access token', [operation]);

  return ctx.viewer;
}

function notFound(id: string, operation: string): SimGraphqlError {
  return new SimGraphqlError('NOT_FOUND', `Could not resolve to a node with the global id of '${id}'`, [operation]);
}

// The viewer's own pending review, by its node id.
function pendingReview(ctx: GraphqlContext, id: string, operation: string): { item: SimPullItem; review: SimReview } {
  const found = ctx.sim.reviewByNodeId(id);
  if (!found || found.review.user.id !== ctx.viewer.id) throw notFound(id, operation);

  return found;
}

function ownComment(ctx: GraphqlContext, operation: string): { item: SimPullItem; comment: SimReviewComment } {
  const id = str(ctx, 'id');
  const found = ctx.sim.reviewCommentByNodeId(id);
  if (!found || !ctx.sim.visibleTo(found.item, found.comment, ctx.viewer)) throw notFound(id, operation);
  if (found.comment.user.id !== ctx.viewer.id) throw new SimGraphqlError('FORBIDDEN', 'Viewer is not the author of the comment', [operation]);

  return found;
}

operations.set('ChangesList', (ctx) => {
  const fullName = repoOf(ctx);
  const states = Array.isArray(ctx.variables.states) ? (ctx.variables.states as string[]) : null;
  const base = typeof ctx.variables.base === 'string' ? ctx.variables.base : null;
  const head = typeof ctx.variables.head === 'string' ? ctx.variables.head : null;
  const pulls = [...ctx.sim.repos.get(fullName)!.items.values()]
    .filter((i): i is SimPullItem => i.pull !== null)
    .filter((i) => !states || states.includes(i.pull.merged ? 'MERGED' : i.state.toUpperCase()))
    .filter((i) => (!base || i.pull.base === base) && (!head || i.pull.head === head))
    .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || b.number - a.number);
  const page = connection(pulls, ctx);

  return { repository: { pullRequests: { ...page, nodes: page.nodes.map((p) => pullNode(ctx.sim, p)) } } };
});

operations.set('ChangeThreads', (ctx) => ({ repository: { pullRequest: { reviewThreads: threadsPage(ctx, pullOf(ctx)) } } }));

operations.set('PendingReview', (ctx) => {
  const item = pullOf(ctx);
  const review = ctx.sim.pendingOf(item, ctx.viewer);

  return {
    repository: {
      pullRequest: {
        id: item.nodeId,
        headRefOid: item.pull.headSha,
        reviews: { nodes: review ? [{ id: review.nodeId, databaseId: review.id, viewerDidAuthor: true }] : [] },
        reviewThreads: threadsPage(ctx, item),
      },
    },
  };
});

operations.set('ViewedFiles', (ctx) => {
  const item = pullOf(ctx);
  const page = connection(ctx.sim.pullFiles(item), ctx);

  return {
    repository: {
      pullRequest: { files: { ...page, nodes: page.nodes.map((f) => ({ path: f.path, viewerViewedState: ctx.sim.viewedState(item, ctx.viewer, f.path) })) } },
    },
  };
});

operations.set('RepoReleases', (ctx) => {
  const fullName = `${str(ctx, 'owner')}/${str(ctx, 'repo')}`;
  const repo = ctx.sim.repos.get(fullName);
  if (!repo) throw new SimGraphqlError('NOT_FOUND', `Could not resolve to a Repository with the name '${fullName}'.`, ['repository']);

  const page = connection([...repo.releases].reverse(), ctx);
  const nodes = page.nodes.map((r) => ({
    tagName: r.tag,
    createdAt: iso(r.createdAt),
    publishedAt: iso(r.createdAt),
    isPrerelease: r.prerelease,
    isDraft: false,
  }));

  return { repository: { releases: { ...page, nodes } } };
});

operations.set('AddPullRequestReview', (ctx) => {
  const item = pullById(ctx, 'addPullRequestReview');
  const review = ctx.sim.addReview(item, ctx.viewer, { commitId: typeof ctx.variables.commit === 'string' ? ctx.variables.commit : undefined });

  return { addPullRequestReview: { pullRequestReview: { id: review.nodeId, databaseId: review.id } } };
});

operations.set('AddPullRequestReviewThread', (ctx) => {
  const input = (ctx.variables.input ?? {}) as Record<string, unknown>;
  const { item, review } = pendingReview(ctx, String(input.pullRequestReviewId ?? ''), 'addPullRequestReviewThread');
  writer(ctx, 'addPullRequestReviewThread');

  const comment = ctx.sim.reviewComment(item, ctx.viewer, {
    body: String(input.body ?? ''),
    path: String(input.path ?? ''),
    subjectType: input.subjectType === 'FILE' ? 'file' : 'line',
    line: typeof input.line === 'number' ? input.line : null,
    startLine: typeof input.startLine === 'number' ? input.startLine : null,
    side: input.side === 'LEFT' ? 'LEFT' : 'RIGHT',
    commitId: review.commitId,
    reviewId: review.id,
  });

  return { addPullRequestReviewThread: { thread: { id: `PRRT_${comment.id}`, comments: { nodes: [commentNode(ctx, item, comment)] } } } };
});

operations.set('AddPullRequestReviewThreadReply', (ctx) => {
  const id = str(ctx, 'thread');
  const found = ctx.sim.threadByNodeId(id);
  if (!found || !ctx.sim.visibleTo(found.item, found.root, ctx.viewer)) throw notFound(id, 'addPullRequestReviewThreadReply');
  writer(ctx, 'addPullRequestReviewThreadReply');

  const review = typeof ctx.variables.review === 'string' ? pendingReview(ctx, ctx.variables.review, 'addPullRequestReviewThreadReply').review : null;
  const comment = ctx.sim.reviewComment(found.item, ctx.viewer, { body: str(ctx, 'body'), inReplyTo: found.root.id, reviewId: review?.id ?? null });

  return { addPullRequestReviewThreadReply: { comment: commentNode(ctx, found.item, comment) } };
});

operations.set('UpdatePullRequestReviewComment', (ctx) => {
  const { item, comment } = ownComment(ctx, 'updatePullRequestReviewComment');

  comment.body = str(ctx, 'body');
  comment.updatedAt = ctx.sim.now();
  ctx.sim.touch(item);

  return { updatePullRequestReviewComment: { pullRequestReviewComment: { id: comment.nodeId } } };
});

operations.set('DeletePullRequestReviewComment', (ctx) => {
  const { item, comment } = ownComment(ctx, 'deletePullRequestReviewComment');

  item.pull.reviewComments = item.pull.reviewComments.filter((c) => c.id !== comment.id && c.inReplyTo !== (comment.inReplyTo === null ? comment.id : -1));
  ctx.sim.touch(item);

  return { deletePullRequestReviewComment: { clientMutationId: null } };
});

operations.set('SubmitPullRequestReview', (ctx) => {
  const { item, review } = pendingReview(ctx, str(ctx, 'id'), 'submitPullRequestReview');
  ctx.sim.submitReview(item, review, str(ctx, 'event') as SimReviewEvent, typeof ctx.variables.body === 'string' ? ctx.variables.body : '');

  return {
    submitPullRequestReview: { pullRequestReview: { databaseId: review.id, url: `${WEB}/${item.repo}/pull/${item.number}#pullrequestreview-${review.id}` } },
  };
});

operations.set('DeletePullRequestReview', (ctx) => {
  const { item, review } = pendingReview(ctx, str(ctx, 'id'), 'deletePullRequestReview');
  ctx.sim.deleteReview(item, review);

  return { deletePullRequestReview: { clientMutationId: null } };
});

for (const [name, field, resolved] of [
  ['ResolveReviewThread', 'resolveReviewThread', true],
  ['UnresolveReviewThread', 'unresolveReviewThread', false],
] as const) {
  operations.set(name, (ctx) => {
    const id = str(ctx, 'id');
    const found = ctx.sim.threadByNodeId(id);
    if (!found) throw notFound(id, field);
    writer(ctx, field);

    ctx.sim.setResolved(found.root, resolved);

    return { [field]: { thread: { id, isResolved: resolved } } };
  });
}

for (const [name, field, viewed] of [
  ['MarkFileAsViewed', 'markFileAsViewed', true],
  ['UnmarkFileAsViewed', 'unmarkFileAsViewed', false],
] as const) {
  operations.set(name, (ctx) => {
    const item = pullById(ctx, field);
    ctx.sim.setViewed(item, ctx.viewer, str(ctx, 'path'), viewed);

    return { [field]: { clientMutationId: null } };
  });
}
