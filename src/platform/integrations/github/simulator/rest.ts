import { checkRunJson, combinedState, commentJson, issueJson, pullJson, repoJson, reviewCommentJson, reviewJson, statusJson, userJson } from './json.js';
import { SimHttpError, validationFailed, type GithubSimulator, type SimItem, type SimPull, type SimStatusState, type SimUser } from './state.js';

// The REST endpoints the simulator answers, as GitHub does: the same
// paths, statuses and messages. One route per endpoint; adding one is
// adding a line here.

export interface RestContext {
  sim: GithubSimulator;
  viewer: SimUser;
  // The pattern's groups, decoded.
  params: string[];
  query: URLSearchParams;
  body: Record<string, unknown>;
  // The simulator's REST root, for the url fields.
  api: string;
  // What the client asked to get back (Accept).
  accept: string;
}

export interface RestResult {
  status?: number;
  body: unknown;
  // A list's page, for the Link header.
  page?: { page: number; perPage: number; total: number };
  // A body that isn't JSON (a raw file): sent as is, with this type.
  contentType?: string;
}

interface Route {
  method: string;
  pattern: RegExp;
  handler: (ctx: RestContext) => RestResult;
}

export const REPO = '/repos/([^/]+)/([^/]+)';

const routes: Route[] = [];

export function route(method: string, path: string, handler: Route['handler']): void {
  routes.push({ method, pattern: new RegExp(`^${path}$`), handler });
}

export function matchRoute(method: string, path: string): { handler: Route['handler']; params: string[] } | null {
  for (const r of routes) {
    if (r.method !== method) continue;

    const match = r.pattern.exec(path);
    if (match) return { handler: r.handler, params: match.slice(1).map(decodeURIComponent) };
  }

  return null;
}

// ── Helpers ──

export function repoOf(ctx: RestContext): string {
  const [owner, name] = ctx.params;

  return `${owner}/${name}`;
}

export function numberOf(ctx: RestContext, at = 2): number {
  return Number(ctx.params[at]);
}

export function requireWrite(viewer: SimUser): void {
  if (viewer.permission !== 'write') throw new SimHttpError(403, 'Resource not accessible by personal access token');
}

export function paginated<T>(items: T[], query: URLSearchParams, map: (item: T) => unknown): RestResult {
  const perPage = Math.min(Number(query.get('per_page') ?? 30) || 30, 100);
  const page = Math.max(Number(query.get('page') ?? 1) || 1, 1);
  const slice = items.slice((page - 1) * perPage, page * perPage);

  return { body: slice.map(map), page: { page, perPage, total: items.length } };
}

function sorted(items: SimItem[], query: URLSearchParams): SimItem[] {
  const field = query.get('sort') === 'updated' ? 'updatedAt' : 'createdAt';
  const asc = query.get('direction') === 'asc';

  return [...items].sort((a, b) => (a[field].getTime() - b[field].getTime() || a.number - b.number) * (asc ? 1 : -1));
}

function byState(items: SimItem[], query: URLSearchParams): SimItem[] {
  const state = query.get('state') ?? 'open';

  return state === 'all' ? items : items.filter((i) => i.state === state);
}

function stringList(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) throw validationFailed([{ field, code: 'invalid' }]);

  return value as string[];
}

export function pullOf(ctx: RestContext): SimItem & { pull: SimPull } {
  return ctx.sim.pull(repoOf(ctx), numberOf(ctx));
}

// ── Users and repos ──

route('GET', '/user', (ctx) => ({ body: userJson(ctx.viewer) }));

// Anyone's public profile; a GitHub App's bot (`<slug>[bot]`) too.
route('GET', '/users/([^/]+)', (ctx) => {
  const user = ctx.sim.findUser(decodeURIComponent(ctx.params[0]!));
  if (!user) throw new SimHttpError(404, 'Not Found');
  return { body: userJson(user) };
});

// Whoever the simulator doesn't know has no access, as in a private repo.
route('GET', `${REPO}/collaborators/([^/]+)/permission`, (ctx) => {
  ctx.sim.repo(repoOf(ctx));
  const user = ctx.sim.findUser(ctx.params[2]!);
  if (!user) throw new SimHttpError(404, 'Not Found');

  return { body: { permission: user.permission, user: userJson(user) } };
});

route('GET', REPO, (ctx) => ({ body: repoJson(ctx.sim.repo(repoOf(ctx)), ctx.api, ctx.viewer) }));

route('GET', `${REPO}/branches/(.+)`, (ctx) => {
  const repo = ctx.sim.repo(repoOf(ctx));
  const name = ctx.params[2]!;
  const sha = repo.branches.get(name);
  if (!sha) throw new SimHttpError(404, 'Branch not found');

  return { body: { name, commit: { sha, url: `${ctx.api}/repos/${repo.fullName}/commits/${sha}` }, protected: repo.protection.has(name) } };
});

route('GET', `${REPO}/actions/workflows`, (ctx) => {
  const { workflows } = ctx.sim.repo(repoOf(ctx));
  const perPage = Number(ctx.query.get('per_page') ?? 30);

  return { body: { total_count: workflows.length, workflows: workflows.slice(0, perPage).map((path, i) => ({ id: i + 1, path, state: 'active' })) } };
});

// ── Issues (pull requests included, as in GitHub) ──

// GitHub's issue search, with the qualifiers the adapters send (repo:,
// is:issue, is:pr, is:open, is:closed); the other words, all of them in the
// title or the body, without case.
route('GET', '/search/issues', (ctx) => {
  const terms = (ctx.query.get('q') ?? '').split(/\s+/).filter(Boolean);
  const repos = terms.filter((t) => t.startsWith('repo:')).map((t) => t.slice(5).toLowerCase());
  const is = new Set(terms.filter((t) => t.startsWith('is:')).map((t) => t.slice(3)));
  const words = terms.filter((t) => !t.startsWith('repo:') && !t.startsWith('is:')).map((t) => t.toLowerCase());
  const items = repos
    .flatMap((r) => {
      const repo = [...ctx.sim.repos.values()].find((x) => x.fullName.toLowerCase() === r);
      return repo ? [...repo.items.values()] : [];
    })
    .filter((i) => !(is.has('issue') && i.pull) && !(is.has('pr') && !i.pull))
    .filter((i) => !is.has('open') || i.state === 'open')
    .filter((i) => !is.has('closed') || i.state === 'closed')
    .filter((i) => words.every((w) => `${i.title}\n${i.body}`.toLowerCase().includes(w)));
  const page = paginated(sorted(items, ctx.query), ctx.query, (i) => issueJson(i, ctx.api));

  return { body: { total_count: items.length, incomplete_results: false, items: page.body } };
});

route('GET', `${REPO}/issues`, (ctx) => {
  const since = ctx.query.get('since');
  let items = byState([...ctx.sim.repo(repoOf(ctx)).items.values()], ctx.query);

  const creator = ctx.query.get('creator');
  const assignee = ctx.query.get('assignee');

  if (since) items = items.filter((i) => i.updatedAt.getTime() >= new Date(since).getTime());
  if (creator) items = items.filter((i) => i.user.login === creator);
  if (assignee) items = items.filter((i) => i.assignees.some((u) => u.login === assignee));

  return paginated(sorted(items, ctx.query), ctx.query, (i) => issueJson(i, ctx.api));
});

route('POST', `${REPO}/issues`, (ctx) => {
  const { title, body, labels, assignees } = ctx.body;
  if (typeof title !== 'string' || title === '') throw validationFailed([{ resource: 'Issue', field: 'title', code: 'missing_field' }]);
  requireWrite(ctx.viewer);

  const item = ctx.sim.createIssue(repoOf(ctx), {
    title,
    body: typeof body === 'string' ? body : '',
    by: ctx.viewer.login,
    labels: labels === undefined ? [] : stringList(labels, 'labels'),
  });
  if (assignees !== undefined) ctx.sim.setAssignees(item, stringList(assignees, 'assignees'));

  return { status: 201, body: issueJson(item, ctx.api) };
});

route('GET', `${REPO}/issues/(\\d+)`, (ctx) => ({ body: issueJson(ctx.sim.item(repoOf(ctx), numberOf(ctx)), ctx.api) }));

route('PATCH', `${REPO}/issues/(\\d+)`, (ctx) => {
  const item = ctx.sim.item(repoOf(ctx), numberOf(ctx));
  const { title, body, state, state_reason: reason, labels, assignees } = ctx.body;
  requireWrite(ctx.viewer);

  ctx.sim.edit(item, { title: title as string | undefined, body: body as string | undefined });
  if (labels !== undefined) ctx.sim.setLabels(item, stringList(labels, 'labels'));
  if (assignees !== undefined) ctx.sim.setAssignees(item, stringList(assignees, 'assignees'));
  if (state === 'closed') ctx.sim.close(item, reason === 'not_planned' ? 'not_planned' : 'completed');
  if (state === 'open') ctx.sim.reopen(item);

  return { body: issueJson(item, ctx.api) };
});

// Sub-issues (#1002): attached by the child's id, not its number; a child
// already attached somewhere can't be attached again.
route('GET', `${REPO}/issues/(\\d+)/sub_issues`, (ctx) => {
  const item = ctx.sim.item(repoOf(ctx), numberOf(ctx));
  const children = item.subIssues.map((n) => ctx.sim.item(repoOf(ctx), n));

  return paginated(children, ctx.query, (c) => issueJson(c, ctx.api));
});

route('POST', `${REPO}/issues/(\\d+)/sub_issues`, (ctx) => {
  const item = ctx.sim.item(repoOf(ctx), numberOf(ctx));
  requireWrite(ctx.viewer);
  const child = [...ctx.sim.repo(repoOf(ctx)).items.values()].find((i) => i.id === ctx.body.sub_issue_id && !i.pull);
  if (!child) throw validationFailed([{ resource: 'Issue', field: 'sub_issue_id', code: 'invalid' }]);
  const attached = [...ctx.sim.repo(repoOf(ctx)).items.values()].some((i) => i.subIssues.includes(child.number));
  if (attached) throw validationFailed([{ resource: 'Issue', field: 'sub_issue_id', code: 'already_exists' }]);

  item.subIssues.push(child.number);

  return { status: 201, body: issueJson(item, ctx.api) };
});

route('GET', `${REPO}/issues/(\\d+)/comments`, (ctx) => {
  const item = ctx.sim.item(repoOf(ctx), numberOf(ctx));

  return paginated(item.comments, ctx.query, (c) => commentJson(item, c, ctx.api));
});

route('POST', `${REPO}/issues/(\\d+)/comments`, (ctx) => {
  const item = ctx.sim.item(repoOf(ctx), numberOf(ctx));
  if (typeof ctx.body.body !== 'string' || ctx.body.body === '') throw validationFailed([{ resource: 'IssueComment', field: 'body', code: 'missing_field' }]);
  requireWrite(ctx.viewer);

  return { status: 201, body: commentJson(item, ctx.sim.comment(item, ctx.viewer, ctx.body.body), ctx.api) };
});

route('POST', `${REPO}/issues/(\\d+)/labels`, (ctx) => {
  const item = ctx.sim.item(repoOf(ctx), numberOf(ctx));
  requireWrite(ctx.viewer);

  ctx.sim.setLabels(item, [...item.labels, ...stringList(ctx.body.labels, 'labels')]);

  return { body: issueJson(item, ctx.api).labels };
});

route('PUT', `${REPO}/issues/(\\d+)/labels`, (ctx) => {
  const item = ctx.sim.item(repoOf(ctx), numberOf(ctx));
  requireWrite(ctx.viewer);

  ctx.sim.setLabels(item, stringList(ctx.body.labels, 'labels'));

  return { body: issueJson(item, ctx.api).labels };
});

route('DELETE', `${REPO}/issues/(\\d+)/labels/(.+)`, (ctx) => {
  const item = ctx.sim.item(repoOf(ctx), numberOf(ctx));
  const name = ctx.params[3]!;
  requireWrite(ctx.viewer);
  if (!item.labels.includes(name)) throw new SimHttpError(404, 'Label does not exist');

  ctx.sim.setLabels(
    item,
    item.labels.filter((l) => l !== name),
  );

  return { body: issueJson(item, ctx.api).labels };
});

route('POST', `${REPO}/issues/(\\d+)/assignees`, (ctx) => {
  const item = ctx.sim.item(repoOf(ctx), numberOf(ctx));
  requireWrite(ctx.viewer);

  ctx.sim.setAssignees(item, [...item.assignees.map((u) => u.login), ...stringList(ctx.body.assignees, 'assignees')]);

  return { status: 201, body: issueJson(item, ctx.api) };
});

route('DELETE', `${REPO}/issues/(\\d+)/assignees`, (ctx) => {
  const item = ctx.sim.item(repoOf(ctx), numberOf(ctx));
  const gone = stringList(ctx.body.assignees, 'assignees');
  requireWrite(ctx.viewer);

  ctx.sim.setAssignees(
    item,
    item.assignees.map((u) => u.login).filter((l) => !gone.includes(l)),
  );

  return { body: issueJson(item, ctx.api) };
});

// ── Pull requests ──

route('GET', `${REPO}/pulls`, (ctx) => {
  const repo = ctx.sim.repo(repoOf(ctx));
  const head = ctx.query.get('head');
  const base = ctx.query.get('base');
  let items = byState(
    [...repo.items.values()].filter((i) => i.pull),
    ctx.query,
  );

  // head is owner:branch; another owner's branch is never this repo's.
  if (head) items = items.filter((i) => `${repo.owner}:${i.pull!.head}` === head);
  if (base) items = items.filter((i) => i.pull!.base === base);

  return paginated(sorted(items, ctx.query), ctx.query, (i) => pullJson(ctx.sim, i as SimItem & { pull: SimPull }, ctx.api, false));
});

route('POST', `${REPO}/pulls`, (ctx) => {
  const { title, head, base, body, draft } = ctx.body;
  requireWrite(ctx.viewer);

  const item = ctx.sim.createPull(repoOf(ctx), ctx.viewer, {
    title: String(title ?? ''),
    head: String(head ?? ''),
    base: String(base ?? ''),
    body: body as string | undefined,
    draft: draft === true,
  });

  return { status: 201, body: pullJson(ctx.sim, item as SimItem & { pull: SimPull }, ctx.api, true) };
});

route('GET', `${REPO}/pulls/(\\d+)`, (ctx) => ({ body: pullJson(ctx.sim, pullOf(ctx), ctx.api, true) }));

// Like GitHub, `draft` isn't taken here: it changes with GraphQL's
// convertPullRequestToDraft / markPullRequestReadyForReview.
route('PATCH', `${REPO}/pulls/(\\d+)`, (ctx) => {
  const item = pullOf(ctx);
  const { title, body, base, state } = ctx.body;
  requireWrite(ctx.viewer);

  ctx.sim.edit(item, { title: title as string | undefined, body: body as string | undefined, base: base as string | undefined });
  if (state === 'closed') ctx.sim.close(item, null);
  if (state === 'open') ctx.sim.reopen(item);

  return { body: pullJson(ctx.sim, item, ctx.api, true) };
});

route('PUT', `${REPO}/pulls/(\\d+)/merge`, (ctx) => {
  const item = pullOf(ctx);
  requireWrite(ctx.viewer);

  const method = ctx.body.merge_method ?? 'merge';
  if (method !== 'merge' && method !== 'squash' && method !== 'rebase')
    throw validationFailed([{ resource: 'PullRequest', field: 'merge_method', code: 'invalid' }]);

  const sha = ctx.sim.merge(item, ctx.viewer, { sha: ctx.body.sha as string | undefined, method });

  return { body: { sha, merged: true, message: 'Pull Request successfully merged' } };
});

// A pending review, and its comments, are only its author's.
route('GET', `${REPO}/pulls/(\\d+)/reviews`, (ctx) => {
  const item = pullOf(ctx);
  const reviews = item.pull.reviews.filter((r) => r.state !== 'PENDING' || r.user.login === ctx.viewer.login);

  return paginated(reviews, ctx.query, (r) => reviewJson(item, r));
});

route('GET', `${REPO}/pulls/(\\d+)/comments`, (ctx) => {
  const item = pullOf(ctx);
  const comments = item.pull.reviewComments.filter((c) => !c.pending);

  return paginated(comments, ctx.query, (c) => reviewCommentJson(item, c, ctx.api));
});

// On a line, a range (start_line) or the whole file (subject_type: file).
route('POST', `${REPO}/pulls/(\\d+)/comments`, (ctx) => {
  const item = pullOf(ctx);
  const { body, commit_id: commitId, path, line, start_line: startLine, side, subject_type: subject } = ctx.body;
  requireWrite(ctx.viewer);
  if (typeof body !== 'string' || body === '') throw validationFailed([{ resource: 'PullRequestReviewComment', field: 'body', code: 'missing_field' }]);

  const comment = ctx.sim.reviewComment(item, ctx.viewer, {
    body,
    commitId: String(commitId ?? ''),
    path: String(path ?? ''),
    line: subject === 'file' ? null : Number(line),
    startLine: subject === 'file' || startLine === undefined || startLine === null ? null : Number(startLine),
    side: side === 'LEFT' ? 'LEFT' : 'RIGHT',
  });

  return { status: 201, body: reviewCommentJson(item, comment, ctx.api) };
});

// ── Commit statuses and check runs ──

const STATUS_STATES: SimStatusState[] = ['pending', 'success', 'failure', 'error'];

route('POST', `${REPO}/statuses/([0-9a-f]{40})`, (ctx) => {
  const { state, context, description, target_url: targetUrl } = ctx.body;
  requireWrite(ctx.viewer);
  if (!STATUS_STATES.includes(state as SimStatusState)) throw validationFailed([{ resource: 'Status', field: 'state', code: 'custom' }]);

  const status = ctx.sim.addStatus(repoOf(ctx), ctx.params[2]!, ctx.viewer, {
    state: state as SimStatusState,
    context: context as string | undefined,
    description: description as string | undefined,
    targetUrl: targetUrl as string | undefined,
  });

  return { status: 201, body: statusJson(status) };
});

function shaOfRef(ctx: RestContext): string {
  const sha = ctx.sim.shaOf(ctx.sim.repo(repoOf(ctx)), ctx.params[2]!);
  if (!sha) throw new SimHttpError(422, `No commit found for SHA: ${ctx.params[2]}`);

  return sha;
}

route('GET', `${REPO}/commits/(.+)/status`, (ctx) => {
  const sha = shaOfRef(ctx);
  const statuses = ctx.sim.latestStatuses(ctx.sim.repo(repoOf(ctx)), sha);

  return { body: { sha, state: combinedState(statuses.map((s) => s.state)), total_count: statuses.length, statuses: statuses.map(statusJson) } };
});

route('GET', `${REPO}/commits/(.+)/statuses`, (ctx) => {
  const sha = shaOfRef(ctx);
  const all = [...(ctx.sim.repo(repoOf(ctx)).statuses.get(sha) ?? [])].reverse();

  return paginated(all, ctx.query, statusJson);
});

route('GET', `${REPO}/commits/(.+)/check-runs`, (ctx) => {
  const sha = shaOfRef(ctx);
  const runs = ctx.sim.repo(repoOf(ctx)).checkRuns.get(sha) ?? [];

  return { body: { total_count: runs.length, check_runs: runs.map(checkRunJson) } };
});
