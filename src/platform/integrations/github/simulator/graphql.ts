import { issueNode, pullNode } from './json.js';
import { SimGraphqlError, SimPartial, type GithubSimulator, type SimAutoMerge, type SimItem, type SimPull, type SimUser } from './state.js';

// The GraphQL operations the simulator answers. Not a GraphQL engine: each
// operation is matched by its name (`query IssuesChangedSince(…)`) and
// answers with a fixed shape, a superset of what the adapter's query asks
// for; the variables carry everything it needs. An adapter query has to use
// one of these names and ask only for fields its handler returns.
//
//   Viewer                         → { viewer }
//   Issue($owner, $name, $number)  → { repository: { issue } }
//   IssuesChangedSince($owner, $name, $since?, $first?, $after?)
//       → { repository: { issues: { nodes, pageInfo } } }, issues only
//         (no pull requests), updatedAt ≥ since, oldest first
//   PullRequest($owner, $name, $number) → { repository: { pullRequest } }
//   PullRequestsByNumber($owner, $name, $n0, $n1…) → { repository: { p0, p1… } },
//       one alias per number (pK: pullRequest(number: $nK)); one that isn't
//       a pull request comes null, with a NOT_FOUND error at its path
//   PullRequestsByUpdated($owner, $name, $first?, $after?, $direction?, $states?)
//       → { repository: { pullRequests: { nodes, pageInfo } } }, by
//         updatedAt (DESC unless $direction is ASC); GitHub has no `since` here
//   IssueClosers($owner, $name, $n0, $n1…) → { repository: { i0, i1… } },
//       one alias per issue number, with what closed it; the simulator
//       doesn't close issues from pull requests: none
//   ConvertPullRequestToDraft($pullRequestId)
//   MarkPullRequestReadyForReview($pullRequestId)
//   EnablePullRequestAutoMerge($pullRequestId, $mergeMethod?)
//   DisablePullRequestAutoMerge($pullRequestId)
//       → { <mutation>: { pullRequest } }

export interface GraphqlContext {
  sim: GithubSimulator;
  viewer: SimUser;
  variables: Record<string, unknown>;
  // The query's text: what tells apart the queries without a name.
  query: string;
}

type Operation = (ctx: GraphqlContext) => unknown;

const operations = new Map<string, Operation>();

export function graphqlOperation(name: string): Operation | null {
  return operations.get(name) ?? null;
}

// Another file's operation (graphql-code.ts) joins these.
export function operation(name: string, run: Operation): void {
  operations.set(name, run);
}

export function str(ctx: GraphqlContext, name: string): string {
  const value = ctx.variables[name];
  if (typeof value !== 'string') throw new SimGraphqlError('INVALID', `Variable $${name} of type String! was provided invalid value`);

  return value;
}

export function repoOf(ctx: GraphqlContext): string {
  const fullName = `${str(ctx, 'owner')}/${str(ctx, 'name')}`;
  if (!ctx.sim.repos.has(fullName)) throw new SimGraphqlError('NOT_FOUND', `Could not resolve to a Repository with the name '${fullName}'.`, ['repository']);

  return fullName;
}

export function itemOf(ctx: GraphqlContext, kind: 'issue' | 'pullRequest'): SimItem {
  const fullName = repoOf(ctx);
  const number = Number(ctx.variables.number);
  const item = ctx.sim.repos.get(fullName)!.items.get(number);
  const isPull = kind === 'pullRequest';

  if (!item || Boolean(item.pull) !== isPull) {
    throw new SimGraphqlError('NOT_FOUND', `Could not resolve to ${isPull ? 'a PullRequest' : 'an Issue'} with the number of ${number}.`, ['repository', kind]);
  }

  return item;
}

export function pullById(ctx: GraphqlContext, field: string): SimItem & { pull: SimPull } {
  const id = str(ctx, 'pullRequestId');
  const item = ctx.sim.itemByNodeId(id);
  if (!item?.pull) throw new SimGraphqlError('NOT_FOUND', `Could not resolve to a node with the global id of '${id}'`, [field]);
  if (ctx.viewer.permission !== 'write') throw new SimGraphqlError('FORBIDDEN', 'Resource not accessible by personal access token', [field]);

  return item as SimItem & { pull: SimPull };
}

// A connection's page; the cursor is the position, opaque like GitHub's.
export function connection<T>(items: T[], ctx: GraphqlContext) {
  const first = Math.min(Number(ctx.variables.first ?? 50) || 50, 100);
  const after = typeof ctx.variables.after === 'string' ? Number(Buffer.from(ctx.variables.after, 'base64').toString().replace('cursor:', '')) : 0;
  const nodes = items.slice(after, after + first);
  const end = after + nodes.length;

  return {
    nodes,
    totalCount: items.length,
    pageInfo: { hasNextPage: end < items.length, endCursor: nodes.length > 0 ? Buffer.from(`cursor:${end}`).toString('base64') : null },
  };
}

operations.set('Viewer', (ctx) => ({ viewer: { login: ctx.viewer.login, databaseId: ctx.viewer.id, id: ctx.viewer.nodeId } }));

operations.set('Issue', (ctx) => ({ repository: { issue: issueNode(itemOf(ctx, 'issue')) } }));

operations.set('IssuesChangedSince', (ctx) => {
  const fullName = repoOf(ctx);
  const since = typeof ctx.variables.since === 'string' ? new Date(ctx.variables.since).getTime() : -Infinity;
  const issues = [...ctx.sim.repos.get(fullName)!.items.values()]
    .filter((i) => !i.pull && i.updatedAt.getTime() >= since)
    .sort((a, b) => a.updatedAt.getTime() - b.updatedAt.getTime() || a.number - b.number);
  const page = connection(issues, ctx);

  return { repository: { issues: { ...page, nodes: page.nodes.map(issueNode) } } };
});

operations.set('PullRequest', (ctx) => ({ repository: { pullRequest: pullNode(ctx.sim, itemOf(ctx, 'pullRequest') as SimItem & { pull: SimPull }) } }));

operations.set('PullRequestsByNumber', (ctx) => {
  const fullName = repoOf(ctx);
  const repository: Record<string, unknown> = {};
  const errors: SimGraphqlError[] = [];

  for (const [name, value] of Object.entries(ctx.variables)) {
    const alias = /^n(\d+)$/.exec(name);
    if (!alias) continue;

    const item = ctx.sim.repos.get(fullName)!.items.get(Number(value));
    const key = `p${alias[1]}`;
    if (item?.pull) {
      repository[key] = pullNode(ctx.sim, item as SimItem & { pull: SimPull });
    } else {
      repository[key] = null;
      errors.push(new SimGraphqlError('NOT_FOUND', `Could not resolve to a PullRequest with the number of ${Number(value)}.`, ['repository', key]));
    }
  }

  return new SimPartial({ repository }, errors);
});

operations.set('PullRequestsByUpdated', (ctx) => {
  const fullName = repoOf(ctx);
  const asc = ctx.variables.direction === 'ASC';
  const states = Array.isArray(ctx.variables.states) ? (ctx.variables.states as string[]) : null;
  const pulls = [...ctx.sim.repos.get(fullName)!.items.values()]
    .filter((i): i is SimItem & { pull: SimPull } => i.pull !== null)
    .filter((i) => !states || states.includes(i.pull.merged ? 'MERGED' : i.state.toUpperCase()))
    .sort((a, b) => (a.updatedAt.getTime() - b.updatedAt.getTime() || a.number - b.number) * (asc ? 1 : -1));
  const page = connection(pulls, ctx);

  return { repository: { pullRequests: { ...page, nodes: page.nodes.map((p) => pullNode(ctx.sim, p)) } } };
});

operations.set('IssueClosers', (ctx) => {
  const fullName = repoOf(ctx);
  const repository: Record<string, unknown> = {};

  for (const [name, value] of Object.entries(ctx.variables)) {
    const alias = /^n(\d+)$/.exec(name);
    const item = alias ? ctx.sim.repos.get(fullName)!.items.get(Number(value)) : undefined;
    if (alias) repository[`i${alias[1]}`] = item && !item.pull ? { timelineItems: { nodes: [] }, closedByPullRequestsReferences: { nodes: [] } } : null;
  }

  return { repository };
});

operations.set('ConvertPullRequestToDraft', (ctx) => {
  const item = pullById(ctx, 'convertPullRequestToDraft');
  ctx.sim.setDraft(item, true);

  return { convertPullRequestToDraft: { pullRequest: pullNode(ctx.sim, item) } };
});

operations.set('MarkPullRequestReadyForReview', (ctx) => {
  const item = pullById(ctx, 'markPullRequestReadyForReview');
  ctx.sim.setDraft(item, false);

  return { markPullRequestReadyForReview: { pullRequest: pullNode(ctx.sim, item) } };
});

operations.set('EnablePullRequestAutoMerge', (ctx) => {
  const item = pullById(ctx, 'enablePullRequestAutoMerge');
  const method = (ctx.variables.mergeMethod ?? 'MERGE') as SimAutoMerge['mergeMethod'];
  ctx.sim.enableAutoMerge(item, ctx.viewer, method);

  return { enablePullRequestAutoMerge: { pullRequest: pullNode(ctx.sim, item) } };
});

operations.set('DisablePullRequestAutoMerge', (ctx) => {
  const item = pullById(ctx, 'disablePullRequestAutoMerge');
  ctx.sim.disableAutoMerge(item);

  return { disablePullRequestAutoMerge: { pullRequest: pullNode(ctx.sim, item) } };
});
