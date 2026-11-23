import type { ActorProfile, WorkState } from '@platform/db/schema.js';
import { actorOf, type Actor, type Cursor, type ExternalRef, type IdempotencyKey, type IdentityRef, type Page } from '../contract/common.js';
import { IntegrationError } from '../contract/errors.js';
import type { ProjectRef } from '../contract/code.js';
import type {
  ExternalWork,
  IssuesCapabilities,
  IssuesIntegration,
  NewProject,
  NewWork,
  Planning,
  WorkComment,
  WorkImage,
  WorkReflection,
} from '../contract/issues.js';
import { keptMarker, markerOf, withMarker } from '../github/shared.js';
import type { LinearClient } from './client.js';

// The issues role on Linear (#501, the plan of 16 Nov, PR 2;
// docs/INTEGRATIONS.md §4, §6). A connection covers the issues of one team
// (the workspace's scope, `issues_scope.linear`).
//
// Refs: a work is the Linear issue's id, its key is the identifier
// (ENG-12); a comment is its id. A comment's idempotency key rides in a
// hidden marker, as on GitHub: Linear keeps an HTML comment in the body.
//
// ronin's state moves Linear's own, by the state's type (a team's states
// are named as it likes, but each has one of Linear's types):
//   new → stays if it's still triage, backlog or todo; if not, the first todo
//   ready → todo (unstarted)
//   in progress → started, not the one for review
//   in review → a started state with "review" in its name, if the team has
//               one; if not, the same as in progress
//   done → completed; discarded → canceled
// A block is a label of the team's (ronin:blocked by default), made the
// first time it's needed; it doesn't move the state.

export type LinearStateType = 'triage' | 'backlog' | 'unstarted' | 'started' | 'completed' | 'canceled' | 'duplicate';

interface LinearState {
  id: string;
  name: string;
  type: LinearStateType;
  position: number;
}

interface LinearIssueNode {
  id: string;
  identifier: string;
  title: string;
  description: string | null;
  url: string;
  updatedAt: string;
  state: { id: string; name: string; type: LinearStateType };
  assignee: { id: string; name: string } | null;
  labels: { nodes: Array<{ id: string; name: string }> };
  cycle?: { id: string } | null;
}

interface LinearCommentNode {
  id: string;
  body: string;
  url: string;
  createdAt: string;
  user: { name: string } | null;
}

const ISSUE_FIELDS = 'id identifier title description url updatedAt state { id name type } assignee { id name } labels { nodes { id name } } cycle { id }';

interface LinearPlanningNodes {
  projects: {
    nodes: Array<{
      id: string;
      name: string;
      description: string | null;
      content: string | null;
      url: string;
      status: { name: string; type: string } | null;
      lead: { name: string } | null;
    }>;
  };
  cycles: { nodes: Array<{ id: string; number: number; name: string | null; startsAt: string; endsAt: string; isActive: boolean }> };
  members: { nodes: Array<{ id: string; name: string; active: boolean }> };
}

// A project's summary in the planning a meeting reads, and Linear's limit on it.
const DESCRIPTION_MAX = 300;
const PROJECT_SUMMARY_MAX = 255;

const Q = {
  issue: `query RoninIssue($id: String!) { issue(id: $id) { ${ISSUE_FIELDS} } }`,
  changed: `query RoninChanged($team: ID!, $since: DateTimeOrDuration!, $first: Int!, $after: String) {
    issues(filter: { team: { id: { eq: $team } }, updatedAt: { gte: $since } }, orderBy: updatedAt, first: $first, after: $after, includeArchived: false) {
      nodes { ${ISSUE_FIELDS} } pageInfo { hasNextPage endCursor } } }`,
  team: 'query RoninTeam($team: String!) { team(id: $team) { states { nodes { id name type position } } labels { nodes { id name } } } }',
  update: 'mutation RoninUpdate($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }',
  comments: 'query RoninComments($id: String!) { issue(id: $id) { comments(first: 250) { nodes { id body url createdAt user { name } } } } }',
  comment: 'mutation RoninComment($input: CommentCreateInput!) { commentCreate(input: $input) { comment { id url } } }',
  label: 'mutation RoninLabel($input: IssueLabelCreateInput!) { issueLabelCreate(input: $input) { issueLabel { id name } } }',
  open: `query RoninOpen($team: ID!, $first: Int!) {
    issues(filter: { team: { id: { eq: $team } }, state: { type: { nin: ["completed", "canceled", "duplicate"] } } }, orderBy: updatedAt, first: $first, includeArchived: false) {
      nodes { ${ISSUE_FIELDS} } } }`,
  find: `query RoninFind($team: ID!, $marker: String!) {
    issues(filter: { team: { id: { eq: $team } }, description: { contains: $marker } }, first: 1, includeArchived: true) { nodes { ${ISSUE_FIELDS} } } }`,
  create: `mutation RoninCreate($input: IssueCreateInput!) { issueCreate(input: $input) { issue { ${ISSUE_FIELDS} } } }`,
  upload: `mutation RoninUpload($contentType: String!, $filename: String!, $size: Int!) {
    fileUpload(contentType: $contentType, filename: $filename, size: $size) { success uploadFile { uploadUrl assetUrl headers { key value } } } }`,
  planning: `query RoninPlanning($team: String!) { team(id: $team) {
    projects(first: 150) { nodes { id name description content url status { name type } lead { name } } }
    cycles(first: 4, filter: { isPast: { eq: false } }, orderBy: createdAt) { nodes { id number name startsAt endsAt isActive } }
    members(first: 100) { nodes { id name active } } } }`,
  statuses: 'query RoninProjectStatuses { projectStatuses { nodes { id type position } } }',
  project: 'mutation RoninProjectCreate($input: ProjectCreateInput!) { projectCreate(input: $input) { success project { id url } } }',
  attach:
    'mutation RoninAttach($issueId: String!, $url: String!, $title: String!) { attachmentLinkURL(issueId: $issueId, url: $url, title: $title) { success } }',
  attachments: 'query RoninAttachments($id: String!) { issue(id: $id) { attachments(first: 100) { nodes { url } } } }',
};

export interface LinearIssuesOptions {
  connectionId: string;
  client: LinearClient;
  // A personal API key writes as its person: `personal`.
  profile: ActorProfile;
  identity: IdentityRef | null;
  // The team it covers: its id in Linear.
  teamId: string;
  // The label a block shows with.
  blockedLabel?: string;
  pageSize?: number;
}

// The cursor: from when to read, the works already read at that exact
// moment, and, in the middle of a read of several pages, where it goes.
interface LinearCursor {
  since: string;
  seen: string[];
  after?: string;
  // While paging: the latest change read so far, and its works.
  max?: string;
  maxIds?: string[];
}

const EPOCH = '1970-01-01T00:00:00.000Z';
const encode = (c: LinearCursor): Cursor => Buffer.from(JSON.stringify(c)).toString('base64url');
function decode(cursor: Cursor | null): LinearCursor {
  if (!cursor) return { since: EPOCH, seen: [] };
  try {
    const c = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as LinearCursor;
    if (typeof c.since !== 'string' || !Array.isArray(c.seen)) throw new Error('sin since');
    return c;
  } catch {
    throw new IntegrationError('invalid', 'ese cursor no es de Linear');
  }
}

const CLOSED: ReadonlySet<LinearStateType> = new Set(['completed', 'canceled', 'duplicate']);
const isReview = (s: { name: string }) => /review|revisi/i.test(s.name);

export class LinearIssues implements IssuesIntegration {
  readonly connectionId: string;
  readonly actor: Actor;
  readonly capabilities: Readonly<IssuesCapabilities> = {
    tasks: 'none',
    customStates: true,
    transitions: false,
    webhooks: false,
    proposals: false,
    planning: true,
  };
  private readonly client: LinearClient;
  private readonly teamId: string;
  private readonly blockedLabel: string;
  private readonly pageSize: number;
  private team: Promise<{ states: LinearState[]; labels: Array<{ id: string; name: string }> }> | null = null;

  constructor(opts: LinearIssuesOptions) {
    this.connectionId = opts.connectionId;
    this.actor = actorOf(opts.profile, opts.identity);
    this.client = opts.client;
    this.teamId = opts.teamId;
    this.blockedLabel = opts.blockedLabel ?? 'ronin:blocked';
    this.pageSize = opts.pageSize ?? 50;
  }

  async get(ref: ExternalRef): Promise<ExternalWork> {
    return this.toWork(await this.node(ref));
  }

  // In the connection's team: the project doesn't say where in Linear. The
  // key rides in a marker at the end of the description, and is looked for
  // in the team before creating.
  async create(work: NewWork, key: IdempotencyKey): Promise<ExternalWork> {
    const marker = markerOf(key);
    const found = await this.client.request<{ issues: { nodes: LinearIssueNode[] } }>('RoninFind', Q.find, { team: this.teamId, marker });
    if (found.issues.nodes[0]) return this.toWork(found.issues.nodes[0]);

    const labelIds: string[] = [];
    for (const name of work.labels ?? []) labelIds.push(await this.labelId(name));
    const made = await this.client.request<{ issueCreate: { issue: LinearIssueNode } }>('RoninCreate', Q.create, {
      input: {
        teamId: this.teamId,
        title: work.title,
        description: withMarker(work.body, marker),
        ...(labelIds.length ? { labelIds } : {}),
        ...(work.assignee ? { assigneeId: work.assignee.id } : {}),
        ...(work.projectId ? { projectId: work.projectId } : {}),
        ...(work.cycleId ? { cycleId: work.cycleId } : {}),
      },
    });
    return this.toWork(made.issueCreate.issue);
  }

  async updateBody(ref: ExternalRef, body: string): Promise<void> {
    const node = await this.node(ref);
    const next = keptMarker(node.description ?? '', body);
    if (next === (node.description ?? '')) return;
    await this.client.request('RoninUpdate', Q.update, { id: node.id, input: { description: next } });
  }

  async changedSince(cursor: Cursor | null): Promise<Page<ExternalWork>> {
    const c = decode(cursor);
    const data = await this.client.request<{ issues: { nodes: LinearIssueNode[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } }>(
      'RoninChanged',
      Q.changed,
      { team: this.teamId, since: c.since, first: this.pageSize, after: c.after ?? null },
    );
    const nodes = data.issues.nodes.filter((n) => !(n.updatedAt === c.since && c.seen.includes(n.id)));

    // The latest change read, across the pages of this read.
    let max = c.max ?? c.since;
    let maxIds = c.max ? [...(c.maxIds ?? [])] : [...c.seen];
    for (const n of data.issues.nodes) {
      if (n.updatedAt > max) [max, maxIds] = [n.updatedAt, [n.id]];
      else if (n.updatedAt === max && !maxIds.includes(n.id)) maxIds.push(n.id);
    }

    const { hasNextPage, endCursor } = data.issues.pageInfo;
    const next: LinearCursor = hasNextPage && endCursor ? { since: c.since, seen: c.seen, after: endCursor, max, maxIds } : { since: max, seen: maxIds };
    return { items: nodes.map((n) => this.toWork(n)), next: encode(next), hasMore: Boolean(hasNextPage && endCursor) };
  }

  async reflectState(ref: ExternalRef, reflection: WorkReflection): Promise<void> {
    const node = await this.node(ref);
    const team = await this.teamOf();
    const target = this.stateFor(reflection.state, node.state, team.states);
    const labels = node.labels.nodes.map((l) => l.id);
    const blocked = node.labels.nodes.find((l) => l.name === this.blockedLabel);

    const input: Record<string, unknown> = {};
    if (target && target.id !== node.state.id) input.stateId = target.id;
    if (reflection.blocked && !blocked) input.labelIds = [...labels, await this.blockedLabelId()];
    if (!reflection.blocked && blocked) input.labelIds = labels.filter((id) => id !== blocked.id);
    if (!Object.keys(input).length) return;

    await this.client.request('RoninUpdate', Q.update, { id: node.id, input });
  }

  // The first 250, which covers any issue a team really has; sorted here,
  // not trusting the API's order.
  async comments(ref: ExternalRef, opts: { last?: number } = {}): Promise<WorkComment[]> {
    const all = (await this.commentNodes(ref))
      .map((c) => ({
        ref: { connectionId: this.connectionId, kind: 'comment', id: c.id, url: c.url },
        author: c.user?.name ?? null,
        body: c.body,
        createdAt: new Date(c.createdAt),
      }))
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    return opts.last !== undefined ? all.slice(-opts.last) : all;
  }

  async comment(ref: ExternalRef, body: string, key: IdempotencyKey): Promise<ExternalRef> {
    const marker = markerOf(key);
    const done = (await this.commentNodes(ref)).find((c) => c.body.includes(marker));
    if (done) return { connectionId: this.connectionId, kind: 'comment', id: done.id, url: done.url };

    const made = await this.client.request<{ commentCreate: { comment: { id: string; url: string } } }>('RoninComment', Q.comment, {
      input: { issueId: ref.id, body: withMarker(body, marker) },
    });
    return { connectionId: this.connectionId, kind: 'comment', id: made.commentCreate.comment.id, url: made.commentCreate.comment.url };
  }

  // Linear's GitHub integration reads the identifier: "Fixes" moves the
  // issue to done when the PR merges, "Part of" only links it.
  async openWorks(opts: { first?: number } = {}): Promise<ExternalWork[]> {
    const data = await this.client.request<{ issues: { nodes: LinearIssueNode[] } }>('RoninOpen', Q.open, {
      team: this.teamId,
      first: opts.first ?? this.pageSize,
    });
    return data.issues.nodes.map((n) => this.toWork(n));
  }

  // Linear keeps one attachment per URL on an issue: linking it again updates
  // it. Except when Linear's GitHub integration made it: it links a PR by
  // itself as soon as the branch names the issue (ronin/red-575/…), usually
  // seconds before ronin, and then refuses this one with «Unable to create
  // issue attachment». The PR being on the issue already is what was wanted.
  async linkChange(ref: ExternalRef, change: { url: string; title: string }): Promise<void> {
    try {
      await this.client.request('RoninAttach', Q.attach, { issueId: ref.id, url: change.url, title: change.title });
    } catch (error) {
      if (error instanceof IntegrationError && error.retryable) throw error;
      if (await this.attached(ref, change.url).catch(() => false)) return;
      throw error;
    }
  }

  private async attached(ref: ExternalRef, url: string): Promise<boolean> {
    const data = await this.client.request<{ issue: { attachments: { nodes: Array<{ url: string }> } } | null }>('RoninAttachments', Q.attachments, {
      id: ref.id,
    });
    const same = (u: string) => u.replace(/\/+$/, '').toLowerCase();

    return (data.issue?.attachments.nodes ?? []).some((a) => same(a.url) === same(url));
  }

  // Linear signs a URL for the file, which goes there as is; the asset's URL
  // is what a description shows it with. Only people of the organization
  // see it.
  async uploadImage(image: WorkImage): Promise<string> {
    const data = await this.client.request<{
      fileUpload: { success: boolean; uploadFile: { uploadUrl: string; assetUrl: string; headers: Array<{ key: string; value: string }> } | null };
    }>('RoninUpload', Q.upload, { contentType: image.contentType, filename: image.name, size: image.data.byteLength });
    const file = data.fileUpload.uploadFile;
    if (!data.fileUpload.success || !file) throw new IntegrationError('invalid', `Linear no dio dónde subir ${image.name}`);

    const headers = Object.fromEntries([
      ['Content-Type', image.contentType],
      ['Cache-Control', 'public, max-age=31536000'],
      ...file.headers.map((h) => [h.key, h.value]),
    ]);
    await this.client.upload(file.uploadUrl, headers, image.data);
    return file.assetUrl;
  }

  // The team's projects (with a summary of each), its current and coming
  // cycles, and its active people.
  async planning(): Promise<Planning> {
    const team = await this.planningNodes();
    return {
      projects: team.projects.nodes
        .map((p) => {
          const description = p.description?.replace(/\s+/g, ' ').trim();
          return {
            id: p.id,
            name: p.name,
            status: p.status?.name ?? '',
            statusType: p.status?.type ?? '',
            ...(description ? { description: description.length > DESCRIPTION_MAX ? `${description.slice(0, DESCRIPTION_MAX - 1)}…` : description } : {}),
            ...(p.lead ? { lead: p.lead.name } : {}),
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name, 'es')),
      cycles: team.cycles.nodes
        .map((c) => ({ id: c.id, number: c.number, ...(c.name ? { name: c.name } : {}), startsAt: c.startsAt, endsAt: c.endsAt, current: c.isActive }))
        .sort((a, b) => a.startsAt.localeCompare(b.startsAt)),
      people: team.members.nodes.filter((m) => m.active).map((m) => ({ id: m.id, name: m.name })),
    };
  }

  // In the team, in the workspace's first backlog status, with the key's
  // marker on its page: one already made with it is the one returned.
  async createProject(project: NewProject, key: IdempotencyKey): Promise<{ id: string; url: string }> {
    const marker = markerOf(key);
    const made = (await this.planningNodes()).projects.nodes.find((p) => (p.content ?? '').includes(marker));
    if (made) return { id: made.id, url: made.url };

    const { projectStatuses } = await this.client.request<{ projectStatuses: { nodes: Array<{ id: string; type: string; position: number }> } }>(
      'RoninProjectStatuses',
      Q.statuses,
    );
    const backlog = projectStatuses.nodes.filter((s) => s.type === 'backlog').sort((a, b) => a.position - b.position)[0];
    const summary = project.description.replace(/\s+/g, ' ').trim();
    const data = await this.client.request<{ projectCreate: { success: boolean; project: { id: string; url: string } | null } }>(
      'RoninProjectCreate',
      Q.project,
      {
        input: {
          name: project.name,
          description: summary.length > PROJECT_SUMMARY_MAX ? `${summary.slice(0, PROJECT_SUMMARY_MAX - 1)}…` : summary,
          content: withMarker(project.content, marker),
          teamIds: [this.teamId],
          ...(backlog ? { statusId: backlog.id } : {}),
          ...(project.leadId ? { leadId: project.leadId } : {}),
        },
      },
    );
    if (!data.projectCreate.success || !data.projectCreate.project) throw new IntegrationError('invalid', 'Linear no creó el proyecto');
    return data.projectCreate.project;
  }

  async setCycle(ref: ExternalRef, cycleId: string): Promise<void> {
    const node = await this.node(ref);
    if (node.cycle?.id === cycleId) return;
    await this.client.request('RoninUpdate', Q.update, { id: node.id, input: { cycleId } });
  }

  async changeReference(ref: ExternalRef, { closes }: { closes: boolean; project: ProjectRef }): Promise<string> {
    const { key } = await this.get(ref);

    return `${closes ? 'Fixes' : 'Part of'} ${key}`;
  }

  async assign(ref: ExternalRef, who: IdentityRef | null): Promise<void> {
    const node = await this.node(ref);
    if ((node.assignee?.id ?? null) === (who?.id ?? null)) return;
    await this.client.request('RoninUpdate', Q.update, { id: node.id, input: { assigneeId: who?.id ?? null } });
  }

  private async planningNodes() {
    const data = await this.client.request<{ team: LinearPlanningNodes | null }>('RoninPlanning', Q.planning, { team: this.teamId });
    if (!data.team) throw new IntegrationError('not_found', `Linear: no hay un equipo ${this.teamId}`);
    return data.team;
  }

  private async commentNodes(ref: ExternalRef): Promise<LinearCommentNode[]> {
    const data = await this.client.request<{ issue: { comments: { nodes: LinearCommentNode[] } } | null }>('RoninComments', Q.comments, { id: ref.id });
    if (!data.issue) throw new IntegrationError('not_found', `Linear: no hay un issue ${ref.id}`);
    return data.issue.comments.nodes;
  }

  private async node(ref: ExternalRef): Promise<LinearIssueNode> {
    const data = await this.client.request<{ issue: LinearIssueNode | null }>('RoninIssue', Q.issue, { id: ref.id });
    if (!data.issue) throw new IntegrationError('not_found', `Linear: no hay un issue ${ref.id}`);
    return data.issue;
  }

  private toWork(n: LinearIssueNode): ExternalWork {
    const closed = CLOSED.has(n.state.type);
    return {
      ref: { connectionId: this.connectionId, kind: 'work', id: n.id, url: n.url },
      key: n.identifier,
      title: n.title,
      body: n.description ?? '',
      status: closed ? 'closed' : 'open',
      stateName: n.state.name,
      closedReason: closed ? (n.state.type === 'completed' ? 'completed' : 'not_planned') : null,
      assignee: n.assignee ? { id: n.assignee.id, login: n.assignee.name } : null,
      blocked: n.labels.nodes.some((l) => l.name === this.blockedLabel),
      url: n.url,
      updatedAt: new Date(n.updatedAt),
    };
  }

  // The team's states and labels, read once per adapter.
  private teamOf() {
    this.team ??= this.client
      .request<{ team: { states: { nodes: LinearState[] }; labels: { nodes: Array<{ id: string; name: string }> } } | null }>('RoninTeam', Q.team, {
        team: this.teamId,
      })
      .then((data) => {
        if (!data.team) throw new IntegrationError('not_found', `Linear: no hay un equipo ${this.teamId}`);
        return { states: [...data.team.states.nodes].sort((a, b) => a.position - b.position), labels: [...data.team.labels.nodes] };
      })
      .catch((error: unknown) => {
        this.team = null;
        throw error;
      });
    return this.team;
  }

  private blockedLabelId(): Promise<string> {
    return this.labelId(this.blockedLabel, '#e0573e');
  }

  // A team's label by name, made the first time it's needed.
  private async labelId(name: string, color = '#8a8f98'): Promise<string> {
    const team = await this.teamOf();
    const found = team.labels.find((l) => l.name === name);
    if (found) return found.id;
    const made = await this.client.request<{ issueLabelCreate: { issueLabel: { id: string; name: string } } }>('RoninLabel', Q.label, {
      input: { teamId: this.teamId, name, color },
    });
    team.labels.push(made.issueLabelCreate.issueLabel);
    return made.issueLabelCreate.issueLabel.id;
  }

  // The team's state for ronin's, or null to leave it as it is.
  private stateFor(state: WorkState, current: { id: string; type: LinearStateType; name: string }, states: LinearState[]): LinearState | null {
    const first = (pick: (s: LinearState) => boolean) => states.find(pick) ?? null;
    const progress = first((s) => s.type === 'started' && !isReview(s)) ?? first((s) => s.type === 'started');
    switch (state) {
      case 'new':
        return ['triage', 'backlog', 'unstarted'].includes(current.type) ? null : first((s) => s.type === 'unstarted');
      case 'ready':
        return current.type === 'unstarted' ? null : first((s) => s.type === 'unstarted');
      case 'in_progress':
        return current.type === 'started' && !isReview(current) ? null : progress;
      case 'in_review': {
        const review = first((s) => s.type === 'started' && isReview(s)) ?? progress;
        return review && current.id === review.id ? null : review;
      }
      case 'done':
        return current.type === 'completed' ? null : first((s) => s.type === 'completed');
      case 'discarded':
        return current.type === 'canceled' || current.type === 'duplicate' ? null : first((s) => s.type === 'canceled');
    }
  }
}
