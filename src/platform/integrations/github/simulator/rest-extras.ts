import { iso, pullJson, reviewJson, userJson, WEB } from './json.js';
import { paginated, pullOf, REPO, repoOf, requireWrite, route, type RestContext } from './rest.js';
import { SimHttpError, validationFailed, type SimComment, type SimRelease, type SimRepo, type SimReviewState, type SimWorkflowRun } from './state.js';
import { addThread, dropReview, startReview } from './threads.js';

// What else the dashboard asks GitHub's REST (#1018): a review with its
// comments, reactions, Actions (runs, a job's log, rerunning what failed)
// and releases with their tags, as GitHub answers them.

const EVENTS: Record<string, Exclude<SimReviewState, 'PENDING' | 'DISMISSED'>> = {
  APPROVE: 'APPROVED',
  REQUEST_CHANGES: 'CHANGES_REQUESTED',
  COMMENT: 'COMMENTED',
};

const REACTIONS = ['+1', '-1', 'laugh', 'confused', 'heart', 'hooray', 'rocket', 'eyes'];

// ── Reviews ──

// Without an event the review stays pending, with its comments in it.
route('POST', `${REPO}/pulls/(\\d+)/reviews`, (ctx) => {
  const item = pullOf(ctx);
  const { commit_id: commitId, event, body, comments } = ctx.body;
  requireWrite(ctx.viewer);

  const state = event === undefined ? null : EVENTS[String(event)];
  const text = typeof body === 'string' ? body : '';
  const list = Array.isArray(comments) ? (comments as Array<Record<string, unknown>>) : [];

  if (state === undefined) throw validationFailed([{ resource: 'PullRequestReview', field: 'event', code: 'invalid' }]);
  if (state === 'CHANGES_REQUESTED' && !text) throw validationFailed([{ resource: 'PullRequestReview', field: 'body', code: 'missing_field' }]);
  if (item.state !== 'open') throw validationFailed([{ resource: 'PullRequestReview', code: 'custom', message: 'Pull request is closed' }]);

  const review = startReview(ctx.sim, item, ctx.viewer, typeof commitId === 'string' ? commitId : item.pull.headSha);

  // All of it or nothing: what fails takes the review with it.
  try {
    for (const c of list) {
      const file = c.subject_type === 'file' || c.line === undefined;

      addThread(ctx.sim, item, ctx.viewer, {
        body: String(c.body ?? ''),
        path: String(c.path ?? ''),
        line: file ? null : Number(c.line),
        startLine: file || c.start_line === undefined ? null : Number(c.start_line),
        side: c.side === 'LEFT' ? 'LEFT' : 'RIGHT',
        commitId: review.commitId,
        reviewId: review.id,
      });
    }

    if (state) {
      ctx.sim.submitReview(item, review, state, text);
      item.pull.requestedReviewers = item.pull.requestedReviewers.filter((u) => u.login !== ctx.viewer.login);
    }
  } catch (error) {
    dropReview(item, review);
    throw error;
  }

  return { body: reviewJson(item, review) };
});

// All of them or none, as GitHub does.
route('POST', `${REPO}/pulls/(\\d+)/requested_reviewers`, (ctx) => {
  const item = pullOf(ctx);
  requireWrite(ctx.viewer);

  const logins = Array.isArray(ctx.body.reviewers) ? ctx.body.reviewers.map(String) : [];
  const users = logins.map((login) => {
    if (login.toLowerCase() === item.user.login.toLowerCase()) throw new SimHttpError(422, 'Review cannot be requested from pull request author.');
    const user = ctx.sim.findUser(login);
    if (!user || user.permission === 'none')
      throw new SimHttpError(
        422,
        `Reviews may only be requested from collaborators. One or more of the users or teams you specified is not a collaborator of the ${item.repo} repository.`,
      );

    return user;
  });
  const waiting = item.pull.requestedReviewers;
  waiting.push(...users.filter((u) => !waiting.some((w) => w.login === u.login)));

  return { status: 201, body: pullJson(ctx.sim, item, ctx.api, true) };
});

// ── Reactions ──

function issueComment(ctx: RestContext): SimComment {
  const id = Number(ctx.params[2]);

  for (const item of ctx.sim.repo(repoOf(ctx)).items.values()) {
    const comment = item.comments.find((c) => c.id === id);
    if (comment) return comment;
  }

  throw new SimHttpError(404, 'Not Found');
}

function reviewComment(ctx: RestContext): SimComment {
  const repo = ctx.sim.repo(repoOf(ctx));
  const id = Number(ctx.params[2]);

  for (const item of repo.items.values()) {
    const comment = item.pull?.reviewComments.find((c) => c.id === id && !c.pending);
    if (comment) return comment;
  }

  throw new SimHttpError(404, 'Not Found');
}

function reactionJson(r: SimComment['reactions'][number]) {
  return { id: r.id, node_id: `REA_${r.id}`, content: r.content, user: userJson(r.user), created_at: iso(r.createdAt) };
}

// One per person and content: again, the one there is (200, not 201).
function react(ctx: RestContext, comment: SimComment) {
  const content = String(ctx.body.content ?? '');
  requireWrite(ctx.viewer);
  if (!REACTIONS.includes(content)) throw validationFailed([{ resource: 'Reaction', field: 'content', code: 'invalid' }]);

  const known = comment.reactions.find((r) => r.content === content && r.user.login === ctx.viewer.login);
  if (known) return { body: reactionJson(known) };

  const reaction = { id: ctx.sim.id(), content, user: ctx.viewer, createdAt: ctx.sim.now() };
  comment.reactions.push(reaction);

  return { status: 201, body: reactionJson(reaction) };
}

for (const [path, find] of [
  ['issues', issueComment],
  ['pulls', reviewComment],
] as const) {
  route('GET', `${REPO}/${path}/comments/(\\d+)/reactions`, (ctx) => paginated(find(ctx).reactions, ctx.query, reactionJson));
  route('POST', `${REPO}/${path}/comments/(\\d+)/reactions`, (ctx) => react(ctx, find(ctx)));
}

// ── Actions ──

function runJson(repo: SimRepo, run: SimWorkflowRun, api: string) {
  return {
    id: run.id,
    name: run.name,
    head_branch: run.headBranch,
    head_sha: run.headSha,
    event: run.event,
    status: run.status,
    conclusion: run.conclusion,
    created_at: iso(run.createdAt),
    html_url: `${WEB}/${repo.fullName}/actions/runs/${run.id}`,
    url: `${api}/repos/${repo.fullName}/actions/runs/${run.id}`,
  };
}

// The newest first, by head_sha or branch (a branch's or a tag's name).
route('GET', `${REPO}/actions/runs`, (ctx) => {
  const repo = ctx.sim.repo(repoOf(ctx));
  const sha = ctx.query.get('head_sha');
  const branch = ctx.query.get('branch');
  const runs = repo.runs.filter((r) => (!sha || r.headSha === sha) && (!branch || r.headBranch === branch)).reverse();
  const page = paginated(runs, ctx.query, (r) => runJson(repo, r, ctx.api));

  return { body: { total_count: runs.length, workflow_runs: page.body }, page: page.page };
});

route('POST', `${REPO}/actions/runs/(\\d+)/rerun-failed-jobs`, (ctx) => {
  requireWrite(ctx.viewer);
  ctx.sim.rerunFailedJobs(repoOf(ctx), Number(ctx.params[2]));

  return { status: 201, body: {} };
});

function jobOf(ctx: RestContext) {
  const id = Number(ctx.params[2]);

  for (const runs of ctx.sim.repo(repoOf(ctx)).checkRuns.values()) {
    const job = runs.find((r) => r.id === id);
    if (job) return job;
  }

  throw new SimHttpError(404, 'Not Found');
}

// GitHub redirects to where the log is kept; the simulator gives it here.
route('GET', `${REPO}/actions/jobs/(\\d+)/logs`, (ctx) => {
  const job = jobOf(ctx);
  if (job.runId === null) throw new SimHttpError(404, 'Not Found');

  return { body: job.log ?? '', contentType: 'text/plain; charset=utf-8' };
});

// ── Tags and releases ──

function releaseJson(repo: SimRepo, release: SimRelease, api: string) {
  return {
    id: release.id,
    node_id: release.nodeId,
    tag_name: release.tagName,
    name: release.name,
    body: release.body,
    draft: false,
    prerelease: release.prerelease,
    author: userJson(release.author),
    created_at: iso(release.createdAt),
    published_at: iso(release.publishedAt),
    html_url: releaseUrl(repo, release),
    url: `${api}/repos/${repo.fullName}/releases/${release.id}`,
  };
}

export function releaseUrl(repo: SimRepo, release: SimRelease): string {
  return `${WEB}/${repo.fullName}/releases/tag/${encodeURIComponent(release.tagName)}`;
}

// The newest first.
route('GET', `${REPO}/releases`, (ctx) => {
  const repo = ctx.sim.repo(repoOf(ctx));

  return paginated([...repo.releases].reverse(), ctx.query, (r) => releaseJson(repo, r, ctx.api));
});

route('GET', `${REPO}/releases/tags/(.+)`, (ctx) => {
  const repo = ctx.sim.repo(repoOf(ctx));
  const release = repo.releases.find((r) => r.tagName === ctx.params[2]);
  if (!release) throw new SimHttpError(404, 'Not Found');

  return { body: releaseJson(repo, release, ctx.api) };
});

route('GET', `${REPO}/git/ref/tags/(.+)`, (ctx) => {
  const repo = ctx.sim.repo(repoOf(ctx));
  const name = ctx.params[2]!;
  const sha = repo.tags.get(name);
  if (!sha) throw new SimHttpError(404, 'Not Found');

  return {
    body: {
      ref: `refs/tags/${name}`,
      node_id: `REF_${name}`,
      url: `${ctx.api}/repos/${repo.fullName}/git/refs/tags/${name}`,
      object: { sha, type: 'commit', url: `${ctx.api}/repos/${repo.fullName}/git/commits/${sha}` },
    },
  };
});

// A tag that isn't there yet is made from the default branch, as GitHub does.
route('POST', `${REPO}/releases`, (ctx) => {
  const fullName = repoOf(ctx);
  const repo = ctx.sim.repo(fullName);
  const { tag_name: tag, name, body, prerelease } = ctx.body;
  requireWrite(ctx.viewer);

  if (typeof tag !== 'string' || tag === '') throw validationFailed([{ resource: 'Release', field: 'tag_name', code: 'missing_field' }]);
  if (repo.releases.some((r) => r.tagName === tag)) throw validationFailed([{ resource: 'Release', field: 'tag_name', code: 'already_exists' }]);
  if (!repo.tags.has(tag)) ctx.sim.tag(fullName, tag, repo.defaultBranch);

  const id = ctx.sim.id();
  const now = ctx.sim.now();
  const release: SimRelease = {
    id,
    nodeId: `RE_${id}`,
    tagName: tag,
    name: typeof name === 'string' ? name : tag,
    body: typeof body === 'string' ? body : '',
    prerelease: prerelease === true,
    author: ctx.viewer,
    createdAt: now,
    publishedAt: now,
  };

  repo.releases.push(release);

  return { status: 201, body: releaseJson(repo, release, ctx.api) };
});
