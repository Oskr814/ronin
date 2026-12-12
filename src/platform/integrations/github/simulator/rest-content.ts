import type { ChangedFile } from '@platform/integrations/contract/code-content.js';
import { iso, reviewJson, userJson } from './json.js';
import { paginated, pullOf, REPO, repoOf, requireWrite, route, type RestContext } from './rest.js';
import { SimHttpError, validationFailed, type SimComment, type SimCommit, type SimReviewEvent, type SimUser } from './state.js';

// The REST endpoints of a pull request's content and review (#970): its
// files and commits, a commit's, a file at a commit, sending a review,
// and the reactions to a comment. rest.ts has the rest.

const WEB = 'https://github.com';

function fileJson(file: ChangedFile) {
  return {
    filename: file.path,
    status: file.status,
    additions: file.additions,
    deletions: file.deletions,
    changes: file.additions + file.deletions,
    ...(file.previousPath ? { previous_filename: file.previousPath } : {}),
    ...(file.patch ? { patch: file.patch } : {}),
  };
}

function commitJson(fullName: string, commit: SimCommit, api: string) {
  const name = commit.author?.login ?? 'ronin';

  return {
    sha: commit.sha,
    commit: {
      message: commit.message,
      author: { name, email: `${name}@example.com`, date: iso(commit.at) },
    },
    author: commit.author ? userJson(commit.author) : null,
    parents: commit.parent ? [{ sha: commit.parent }] : [],
    html_url: `${WEB}/${fullName}/commit/${commit.sha}`,
    url: `${api}/repos/${fullName}/commits/${commit.sha}`,
  };
}

route('GET', `${REPO}/pulls/(\\d+)/files`, (ctx) => paginated(ctx.sim.pullFiles(pullOf(ctx)), ctx.query, fileJson));

route('GET', `${REPO}/pulls/(\\d+)/commits`, (ctx) => {
  const item = pullOf(ctx);

  return paginated(ctx.sim.pullCommits(item), ctx.query, (c) => commitJson(item.repo, c, ctx.api));
});

route('GET', `${REPO}/commits/([0-9a-f]{40})`, (ctx) => {
  const repo = ctx.sim.repo(repoOf(ctx));
  const commit = ctx.sim.commit(repo, ctx.params[2]!);

  return { body: { ...commitJson(repo.fullName, commit, ctx.api), files: ctx.sim.commitFiles(repo, commit.sha).map(fileJson) } };
});

// A file's contents in base64, or raw when asked for (Accept: …raw).
route('GET', `${REPO}/contents/(.+)`, (ctx) => {
  const repo = ctx.sim.repo(repoOf(ctx));
  const at = ctx.sim.shaOf(repo, ctx.query.get('ref') ?? repo.defaultBranch);
  const path = ctx.params[2]!;
  const text = at ? repo.commits.get(at)?.tree.get(path) : undefined;
  if (text === undefined) throw new SimHttpError(404, 'Not Found');

  const content = Buffer.from(text).toString('base64');

  return { body: { type: 'file', path, name: path.split('/').pop(), encoding: 'base64', size: Buffer.byteLength(text), content } };
});

const EVENTS: SimReviewEvent[] = ['APPROVE', 'REQUEST_CHANGES', 'COMMENT'];

// As POST /pulls/{n}/reviews with an event: sent at once, with its
// comments on lines. Asking for changes or commenting needs a body.
route('POST', `${REPO}/pulls/(\\d+)/reviews`, (ctx) => {
  const item = pullOf(ctx);
  const { event, body, commit_id: commitId, comments } = ctx.body;
  requireWrite(ctx.viewer);
  if (!EVENTS.includes(event as SimReviewEvent)) throw validationFailed([{ resource: 'PullRequestReview', field: 'event', code: 'invalid' }]);
  if (event !== 'APPROVE' && !body && !(Array.isArray(comments) && comments.length > 0)) throw validationFailed(['Body is required for this event']);

  const review = ctx.sim.addReview(item, ctx.viewer, {
    event: event as SimReviewEvent,
    body: typeof body === 'string' ? body : '',
    commitId: typeof commitId === 'string' ? commitId : undefined,
  });
  for (const c of (comments ?? []) as Array<Record<string, unknown>>) {
    ctx.sim.reviewComment(item, ctx.viewer, {
      body: String(c.body ?? ''),
      path: String(c.path ?? ''),
      line: Number(c.line),
      startLine: c.start_line === undefined ? null : Number(c.start_line),
      side: c.side === 'LEFT' ? 'LEFT' : 'RIGHT',
      commitId: review.commitId,
      reviewId: review.id,
    });
  }

  return { body: reviewJson(item, review) };
});

// ── Reactions ──

function issueCommentOf(ctx: RestContext): SimComment {
  const id = Number(ctx.params[2]);
  const comment = [...ctx.sim.repo(repoOf(ctx)).items.values()].flatMap((i) => i.comments).find((c) => c.id === id);
  if (!comment) throw new SimHttpError(404, 'Not Found');

  return comment;
}

function reviewCommentOf(ctx: RestContext): SimComment {
  const id = Number(ctx.params[2]);
  const comment = [...ctx.sim.repo(repoOf(ctx)).items.values()].flatMap((i) => i.pull?.reviewComments ?? []).find((c) => c.id === id);
  if (!comment) throw new SimHttpError(404, 'Not Found');

  return comment;
}

const reactionJson = (r: { content: string; user: SimUser; createdAt: Date }) => ({ content: r.content, user: userJson(r.user), created_at: iso(r.createdAt) });

for (const [kind, find] of [
  ['issues', issueCommentOf],
  ['pulls', reviewCommentOf],
] as const) {
  route('GET', `${REPO}/${kind}/comments/(\\d+)/reactions`, (ctx) => paginated(find(ctx).reactions, ctx.query, reactionJson));

  route('POST', `${REPO}/${kind}/comments/(\\d+)/reactions`, (ctx) => {
    const comment = find(ctx);
    const content = String(ctx.body.content ?? '');
    if (!['+1', '-1', 'laugh', 'confused', 'heart', 'hooray', 'rocket', 'eyes'].includes(content)) {
      throw validationFailed([{ resource: 'Reaction', field: 'content', code: 'invalid' }]);
    }

    const added = ctx.sim.react(comment, ctx.viewer, content);
    const reaction = comment.reactions.find((r) => r.content === content && r.user.id === ctx.viewer.id)!;

    return { status: added ? 201 : 200, body: reactionJson(reaction) };
  });
}
