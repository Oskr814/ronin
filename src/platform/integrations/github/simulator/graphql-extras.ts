import { closingIssues } from './graphql-code.js';
import { connection, itemOf, operation, repoOf, type GraphqlContext } from './graphql.js';
import { actorNode, iso, issueNode, pullNode, WEB } from './json.js';
import { SimGraphqlError, type SimItem, type SimPull } from './state.js';

// The GraphQL of Métricas and of projects (#1018), joined to graphql.ts's
// operations:
//
//   RepoReleases($owner, $repo, $after?) → { repository: { releases } },
//       the newest first
//   anonymous($owner, $repo, $after?): activity.ts's two queries without a
//       name, the same variables; their text tells them apart (issues or
//       pullRequests, and the states it asks for), the last updated first
//   RoninParentIssue, RoninMilestone, RoninMilestones, RoninIssueGroup
//       ($owner, $name, …): the simulator has no sub-issues nor milestones,
//       so an issue groups nothing and there's no milestone

type Pull = SimItem & { pull: SimPull };

// activity.ts names the repo $repo, not $name.
function activityRepo(ctx: GraphqlContext): string {
  return repoOf({ ...ctx, variables: { ...ctx.variables, name: ctx.variables.repo } });
}

operation('RepoReleases', (ctx) => {
  const fullName = activityRepo(ctx);
  const releases = [...ctx.sim.repo(fullName).releases].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id);
  const page = connection(releases, ctx);
  const nodes = page.nodes.map((r) => ({
    tagName: r.tagName,
    name: r.name,
    url: `${WEB}/${fullName}/releases/tag/${encodeURIComponent(r.tagName)}`,
    createdAt: iso(r.createdAt),
    publishedAt: iso(r.publishedAt),
    isPrerelease: r.prerelease,
    isDraft: false,
  }));

  return { repository: { releases: { ...page, nodes } } };
});

operation('anonymous', (ctx) => {
  const field = /\b(issues|pullRequests)\(/.exec(ctx.query)?.[1];
  if (!field) throw new SimGraphqlError('INVALID', 'simulador: no hay una operación GraphQL sin nombre para esta consulta');

  const fullName = activityRepo(ctx);
  const first = Number(/\b(?:issues|pullRequests)\(first:\s*(\d+)/.exec(ctx.query)?.[1] ?? 50);
  const states =
    /\bstates:\s*\[([A-Z_,\s]+)\]/
      .exec(ctx.query)?.[1]
      ?.split(/[\s,]+/)
      .filter(Boolean) ?? null;
  const isPull = field === 'pullRequests';
  const items = [...ctx.sim.repo(fullName).items.values()]
    .filter((i) => Boolean(i.pull) === isPull)
    .filter((i) => !states || states.includes(i.pull?.merged ? 'MERGED' : i.state.toUpperCase()))
    .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || b.number - a.number);
  const page = connection(items, { ...ctx, variables: { ...ctx.variables, first } });
  const nodes = page.nodes.map((i) => (isPull ? pullActivity(ctx, i as Pull) : { ...issueNode(i), timelineItems: { nodes: [] } }));

  return { repository: { [field]: { ...page, nodes } } };
});

// What Métricas reads of a pull request: its reviews sent, and what it closes.
function pullActivity(ctx: GraphqlContext, item: Pull) {
  const reviews = item.pull.reviews.filter((r) => r.state !== 'PENDING');

  return {
    ...pullNode(ctx.sim, item),
    closingIssuesReferences: closingIssues(ctx, item),
    reviews: { nodes: reviews.map((r) => ({ author: actorNode(r.user), state: r.state, submittedAt: iso(r.submittedAt) })) },
    timelineItems: { nodes: [] },
  };
}

operation('RoninParentIssue', (ctx) => {
  const issue = issueNode(itemOf(ctx, 'issue'));

  return { repository: { issue: { ...issue, subIssues: { totalCount: 0, nodes: [] } } } };
});

operation('RoninMilestone', (ctx) => {
  repoOf(ctx);

  return { repository: { milestone: null } };
});

operation('RoninMilestones', (ctx) => {
  repoOf(ctx);

  return { repository: { milestones: { nodes: [] } } };
});

operation('RoninIssueGroup', (ctx) => {
  itemOf(ctx, 'issue');

  return { repository: { issue: { parent: null, milestone: null } } };
});
