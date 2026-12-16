import type { SimGit } from './git.js';
import { commitJson, compareJson, contentJson, fileJson } from './json.js';
import { numberOf, paginated, REPO, repoOf, route, type RestContext } from './rest.js';
import { SimHttpError } from './state.js';

// The code of the repos, from the simulator's git (#1018): contents,
// commits, compare and the files and commits of a pull request, as GitHub
// answers them. Without gitRoot there's no code: 404, as before.

function gitOf(ctx: RestContext): { git: SimGit; fullName: string } {
  const fullName = repoOf(ctx);

  ctx.sim.repo(fullName);
  if (!ctx.sim.git) throw new SimHttpError(404, 'Not Found');

  return { git: ctx.sim.git, fullName };
}

// What a pull request changes: from where it meets its base (the base before
// the merge, once merged) to its head.
function pullRange(ctx: RestContext): { git: SimGit; fullName: string; from: string; to: string } {
  const { git, fullName } = gitOf(ctx);
  const { pull } = ctx.sim.pull(fullName, numberOf(ctx));
  const base = pull.merged && pull.mergeCommitSha ? `${pull.mergeCommitSha}^1` : ctx.sim.repo(fullName).branches.get(pull.base);
  const from = base ? git.mergeBase(fullName, base, pull.headSha) : null;
  if (!from) throw new SimHttpError(404, 'Not Found');

  return { git, fullName, from, to: pull.headSha };
}

route('GET', `${REPO}/contents/(.+)`, (ctx) => {
  const { git, fullName } = gitOf(ctx);
  const ref = ctx.query.get('ref') ?? ctx.sim.repo(fullName).defaultBranch;
  const entry = git.entryAt(fullName, ref, ctx.params[2]!);
  if (!entry) throw new SimHttpError(404, 'Not Found');

  if (entry.type === 'file' && ctx.accept.includes('application/vnd.github.raw')) {
    return { body: entry.content, contentType: 'application/vnd.github.raw; charset=utf-8' };
  }

  return { body: contentJson(fullName, ref, entry, ctx.api) };
});

route('GET', `${REPO}/pulls/(\\d+)/files`, (ctx) => {
  const { git, fullName, from, to } = pullRange(ctx);

  return paginated(git.diff(fullName, from, to), ctx.query, (f) => fileJson(fullName, to, f));
});

route('GET', `${REPO}/pulls/(\\d+)/commits`, (ctx) => {
  const { git, fullName, from, to } = pullRange(ctx);

  return paginated(git.log(fullName, from, to), ctx.query, (c) => commitJson(fullName, c, ctx.api));
});

route('GET', `${REPO}/commits/([^/]+)`, (ctx) => {
  const { git, fullName } = gitOf(ctx);
  const commit = git.commitOf(fullName, ctx.params[2]!);
  if (!commit) throw new SimHttpError(422, `No commit found for SHA: ${ctx.params[2]}`);

  return { body: commitJson(fullName, commit, ctx.api, git.diff(fullName, commit.parents[0] ?? null, commit.sha)) };
});

route('GET', `${REPO}/compare/(.+?)\\.\\.\\.(.+)`, (ctx) => {
  const { git, fullName } = gitOf(ctx);
  const base = git.commitOf(fullName, ctx.params[2]!);
  const head = git.commitOf(fullName, ctx.params[3]!);
  const meet = base && head ? git.mergeBase(fullName, base.sha, head.sha) : null;
  const mergeBase = meet ? git.commitOf(fullName, meet) : null;
  if (!base || !head || !mergeBase) throw new SimHttpError(404, 'Not Found');

  return {
    body: compareJson(fullName, ctx.api, {
      base,
      head,
      mergeBase,
      ahead: git.log(fullName, mergeBase.sha, head.sha),
      behind: git.log(fullName, mergeBase.sha, base.sha).length,
      files: git.diff(fullName, mergeBase.sha, head.sha),
    }),
  };
});
