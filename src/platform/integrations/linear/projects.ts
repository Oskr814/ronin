import type { ExternalRef } from '../contract/common.js';
import { IntegrationError } from '../contract/errors.js';
import type { ExternalWork } from '../contract/issues.js';
import { childOf, pullNumberOf, type ExternalProject, type ProjectBlocker, type ProjectChange, type ProjectsRead } from '../contract/projects.js';
import { madeForSpec } from '../github/shared.js';
import type { LinearClient } from './client.js';
import type { LinearIssueNode } from './queries.js';

// Linear's projects (#954), with their issues. A project has no key: it's
// found by its name among the team's, or by its link, whose last part ends
// in its slugId (https://linear.app/<workspace>/project/checkout-en-un-paso-1a2b3c4d5e6f).
// Its issues are all of its own, of any team. The changes of an issue are
// its attachments that are pull requests (GitHub's integration puts them there).

const ISSUE_FIELDS = 'id identifier title description url updatedAt state { id name type } assignee { id name } labels { nodes { id name } }';
const PROJECT_FIELDS = `id name description content url status { name type }
  issues(first: 250, includeArchived: false) { nodes { ${ISSUE_FIELDS} attachments { nodes { url metadata } } } pageInfo { hasNextPage } }`;
const LINK = /linear\.app\/[^/]+\/project\/[^/?#]*?([0-9a-f]{8,})(?:[/?#]|$)/i;

export const PROJECTS_Q = {
  project: `query RoninProject($id: String!) { project(id: $id) { ${PROJECT_FIELDS} } }`,
  search: `query RoninProjects($team: String!, $name: String!, $first: Int!) {
    team(id: $team) { projects(first: $first, filter: { name: { containsIgnoreCase: $name } }) { nodes { ${PROJECT_FIELDS} } } } }`,
  works: `query RoninProjectWorks($id: String!, $after: String) { project(id: $id) {
    issues(first: 100, after: $after, includeArchived: false) { nodes { ${ISSUE_FIELDS} } pageInfo { hasNextPage endCursor } } } }`,
  blockers: `query RoninProjectBlockers($id: String!, $after: String) { project(id: $id) {
    issues(first: 100, after: $after, includeArchived: false) { nodes { id inverseRelations(first: 20) { nodes { type issue { id } } } }
      pageInfo { hasNextPage endCursor } } } }`,
  of: 'query RoninIssueProject($id: String!) { issue(id: $id) { project { id url } } }',
};

interface Attachment {
  url: string;
  metadata?: { status?: string; draft?: boolean; userLogin?: string } | null;
}

interface ProjectNode {
  id: string;
  name: string;
  description: string | null;
  content: string | null;
  url: string;
  status: { name: string; type: string } | null;
  issues: { nodes: Array<LinearIssueNode & { attachments?: { nodes: Attachment[] } }>; pageInfo?: { hasNextPage: boolean } };
}

export interface LinearProjectsOptions {
  connectionId: string;
  client: LinearClient;
  teamId: string;
  // The adapter's own view of an issue: its state and whether it's done.
  toWork: (node: LinearIssueNode) => ExternalWork;
}

export class LinearProjects implements ProjectsRead {
  constructor(private readonly opts: LinearProjectsOptions) {}

  async get(ref: ExternalRef): Promise<ExternalProject> {
    const data = await this.opts.client.request<{ project: ProjectNode | null }>('RoninProject', PROJECTS_Q.project, { id: ref.id });
    if (!data.project) throw new IntegrationError('not_found', `Linear: no hay un proyecto ${ref.id}`);

    return this.view(data.project);
  }

  async search(query: string, opts: { first?: number } = {}): Promise<ExternalProject[]> {
    const q = query.trim();
    const slugId = LINK.exec(q)?.[1];
    if (slugId) {
      const found = await this.get({ connectionId: this.opts.connectionId, kind: 'project', id: slugId }).catch((error: unknown) => {
        if (error instanceof IntegrationError && error.code === 'not_found') return null;
        throw error;
      });

      return found ? [found] : [];
    }
    if (q.length < 2) return [];

    const data = await this.opts.client.request<{ team: { projects: { nodes: ProjectNode[] } } | null }>('RoninProjects', PROJECTS_Q.search, {
      team: this.opts.teamId,
      name: q,
      first: Math.min(opts.first ?? 5, 20),
    });

    return (data.team?.projects.nodes ?? []).map((p) => this.view(p));
  }

  async works(ref: ExternalRef): Promise<ExternalWork[]> {
    type Read = { project: { issues: { nodes: LinearIssueNode[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } | null };
    const found: ExternalWork[] = [];
    let after: string | null = null;
    do {
      const data: Read = await this.opts.client.request<Read>('RoninProjectWorks', PROJECTS_Q.works, { id: ref.id, after });
      if (!data.project) throw new IntegrationError('not_found', `Linear: no hay un proyecto ${ref.id}`);

      const { nodes, pageInfo } = data.project.issues;
      found.push(...nodes.map((n) => this.opts.toWork({ ...n, labels: n.labels ?? { nodes: [] } })));
      after = pageInfo.hasNextPage ? pageInfo.endCursor : null;
    } while (after);

    return found;
  }

  // A relation of type «blocks» goes from the issue that blocks: the ones
  // that arrive at an issue are its inverse ones.
  async blockers(ref: ExternalRef): Promise<ProjectBlocker[]> {
    type Node = { id: string; inverseRelations: { nodes: Array<{ type: string; issue: { id: string } }> } };
    type Read = { project: { issues: { nodes: Node[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } | null };
    const found: ProjectBlocker[] = [];
    let after: string | null = null;
    do {
      const data: Read = await this.opts.client.request<Read>('RoninProjectBlockers', PROJECTS_Q.blockers, { id: ref.id, after });
      if (!data.project) throw new IntegrationError('not_found', `Linear: no hay un proyecto ${ref.id}`);

      const { nodes, pageInfo } = data.project.issues;
      for (const node of nodes)
        for (const relation of node.inverseRelations.nodes) if (relation.type === 'blocks') found.push({ work: node.id, needs: relation.issue.id });
      after = pageInfo.hasNextPage ? pageInfo.endCursor : null;
    } while (after);

    return found;
  }

  async of(work: ExternalRef): Promise<ExternalRef | null> {
    const data = await this.opts.client.request<{ issue: { project: { id: string; url: string } | null } | null }>('RoninIssueProject', PROJECTS_Q.of, {
      id: work.id,
    });
    if (!data.issue) throw new IntegrationError('not_found', `Linear: no hay un issue ${work.id}`);
    const project = data.issue.project;

    return project ? { connectionId: this.opts.connectionId, kind: 'project', id: project.id, url: project.url } : null;
  }

  private view(p: ProjectNode): ExternalProject {
    const type = p.status?.type ?? 'started';

    return {
      ref: { connectionId: this.opts.connectionId, kind: 'project', id: p.id, url: p.url },
      kind: 'project',
      key: null,
      title: p.name,
      body: p.content || p.description || '',
      stateName: p.status?.name ?? '',
      open: type !== 'completed' && type !== 'canceled',
      url: p.url,
      children: p.issues.nodes.map((n) =>
        childOf(this.opts.toWork({ ...n, labels: n.labels ?? { nodes: [] } }), {
          changes: changesOf(n.attachments?.nodes ?? []),
          started: n.state.type === 'started',
        }),
      ),
      ...(p.issues.pageInfo?.hasNextPage ? { partial: true as const } : {}),
      ...(madeForSpec(p.content) ? { madeByRonin: true as const } : {}),
    };
  }
}

// The attachments that are pull requests, with the state GitHub's integration keeps in them.
function changesOf(attachments: Attachment[]): ProjectChange[] {
  return attachments.flatMap((a) => {
    const number = pullNumberOf(a.url);
    if (number === null) return [];
    const status = a.metadata?.status?.toLowerCase() ?? 'open';
    const state = status === 'merged' ? 'merged' : status === 'closed' ? 'closed' : a.metadata?.draft || status === 'draft' ? 'draft' : 'open';

    return [{ url: a.url, number, state, author: a.metadata?.userLogin ?? null }];
  });
}
