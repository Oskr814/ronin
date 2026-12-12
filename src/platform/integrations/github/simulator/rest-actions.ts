import { iso } from './json.js';
import { paginated, REPO, repoOf, requireWrite, route, type RestContext } from './rest.js';
import { SimHttpError, type SimRelease, type SimRepo, type SimRun } from './state.js';

// The REST endpoints of GitHub Actions and Releases (#970): the runs of a
// branch, tag or commit, a job's log, rerunning what failed, tags and
// releases. rest.ts has the rest.

const WEB = 'https://github.com';

const OUT_OF_MINUTES = 'The job was not started because recent account payments have failed or your spending limit needs to be increased.';

function runJson(repo: SimRepo, run: SimRun) {
  return {
    id: run.id,
    name: run.name,
    head_sha: run.headSha,
    head_branch: run.headBranch,
    event: run.event,
    status: run.status,
    conclusion: run.conclusion,
    html_url: `${WEB}/${repo.fullName}/actions/runs/${run.id}`,
  };
}

function releaseJson(repo: SimRepo, release: SimRelease) {
  return {
    id: release.id,
    tag_name: release.tag,
    name: release.name,
    body: release.body,
    prerelease: release.prerelease,
    draft: false,
    created_at: iso(release.createdAt),
    published_at: iso(release.createdAt),
    html_url: `${WEB}/${repo.fullName}/releases/tag/${encodeURIComponent(release.tag)}`,
  };
}

function jobOf(ctx: RestContext): { log: string; outOfMinutes: boolean } {
  const id = Number(ctx.params[2]);
  const job = ctx.sim
    .repo(repoOf(ctx))
    .runs.find((r) => r.jobs.has(id))
    ?.jobs.get(id);
  if (!job) throw new SimHttpError(404, 'Not Found');

  return job;
}

// The newest first, as GitHub; by head_sha, branch (a tag's name too) or event.
route('GET', `${REPO}/actions/runs`, (ctx) => {
  const repo = ctx.sim.repo(repoOf(ctx));
  const sha = ctx.query.get('head_sha');
  const branch = ctx.query.get('branch');
  const runs = [...repo.runs]
    .reverse()
    .filter((r) => !sha || r.headSha === sha)
    .filter((r) => !branch || r.headBranch === branch);
  const page = paginated(runs, ctx.query, (r) => runJson(repo, r));

  return { body: { total_count: runs.length, workflow_runs: page.body } };
});

route('POST', `${REPO}/actions/runs/(\\d+)/rerun-failed-jobs`, (ctx) => {
  const repo = ctx.sim.repo(repoOf(ctx));
  const run = repo.runs.find((r) => r.id === Number(ctx.params[2]));
  if (!run) throw new SimHttpError(404, 'Not Found');
  requireWrite(ctx.viewer);

  ctx.sim.rerun(repo, run);

  return { status: 201, body: {} };
});

// A job that never started has no log.
route('GET', `${REPO}/actions/jobs/(\\d+)/logs`, (ctx) => {
  const job = jobOf(ctx);
  if (job.outOfMinutes) throw new SimHttpError(404, 'Not Found');

  return { text: job.log, body: null };
});

// A job of Actions is also a check run, with the same id.
route('GET', `${REPO}/check-runs/(\\d+)/annotations`, (ctx) => {
  const job = jobOf(ctx);

  return { body: job.outOfMinutes ? [{ annotation_level: 'failure', message: OUT_OF_MINUTES, path: '.github' }] : [] };
});

// ── Tags and releases ──

route('GET', `${REPO}/git/ref/tags/(.+)`, (ctx) => {
  const repo = ctx.sim.repo(repoOf(ctx));
  const tag = ctx.params[2]!;
  const sha = repo.tags.get(tag);
  if (!sha) throw new SimHttpError(404, 'Not Found');

  return { body: { ref: `refs/tags/${tag}`, object: { sha, type: 'commit' } } };
});

route('GET', `${REPO}/releases/tags/(.+)`, (ctx) => {
  const repo = ctx.sim.repo(repoOf(ctx));
  const release = repo.releases.find((r) => r.tag === ctx.params[2]);
  if (!release) throw new SimHttpError(404, 'Not Found');

  return { body: releaseJson(repo, release) };
});

route('GET', `${REPO}/releases`, (ctx) => {
  const repo = ctx.sim.repo(repoOf(ctx));

  return paginated([...repo.releases].reverse(), ctx.query, (r) => releaseJson(repo, r));
});

route('POST', `${REPO}/releases`, (ctx) => {
  const repo = ctx.sim.repo(repoOf(ctx));
  const { tag_name: tag, name, body, prerelease } = ctx.body;
  requireWrite(ctx.viewer);

  const release = ctx.sim.createRelease(repo, {
    tag: String(tag ?? ''),
    name: typeof name === 'string' ? name : undefined,
    body: typeof body === 'string' ? body : undefined,
    prerelease: prerelease === true,
  });

  return { status: 201, body: releaseJson(repo, release) };
});
