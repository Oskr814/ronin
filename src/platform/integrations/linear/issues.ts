import type { ActorProfile, WorkState } from '@platform/db/schema.js';
import { actorOf, type Actor, type Cursor, type ExternalRef, type IdempotencyKey, type IdentityRef, type Page } from '../contract/common.js';
import { IntegrationError } from '../contract/errors.js';
import type { ProjectRef } from '../contract/code.js';
import {
  isClosingState,
  type ClosedReason,
  type ExternalWork,
  type IssuesCapabilities,
  type IssuesIntegration,
  type NewProject,
  type NewWork,
  type Planning,
  type WorkComment,
  type WorkImage,
  type WorkReflection,
} from '../contract/issues.js';
import { keptMarker, markerOf, withMarker } from '../github/shared.js';
import type { ActivityRead, WorkActivity } from '../contract/activity.js';
import { teamWorkActivity } from './activity.js';
import type { ProjectsRead } from '../contract/projects.js';
import type { LinearClient } from './client.js';
import { LinearProjects } from './projects.js';
import { Q, type LinearCommentNode, type LinearIssueNode, type LinearPlanningNodes, type LinearState, type LinearStateType } from './queries.js';
import { Fresh } from '../contract/fresh.js';
import { decode, encode, type LinearCursor } from './cursor.js';
import type { StateMap, TrackerStatuses } from '../contract/states.js';
import { mappedState, statusesOf } from './states.js';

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
// With Ajustes' mapping of the states (#1022), to its statuses instead
// (contract/states.ts): any of the team's is reachable, so to the
// destination; discarded without one goes to done's.
// A closed issue (completed, canceled) stays closed: an open state doesn't
// reopen it, and only done or discarded moves it.
// A block is a label of the team's (ronin:blocked by default), made the
// first time it's needed; it doesn't move the state.

// A project's summary in the planning a meeting reads, and Linear's limit on it.
const DESCRIPTION_MAX = 300;
const PROJECT_SUMMARY_MAX = 255;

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
  // What an admin set in Ajustes (#1022), read again as it changes: the
  // connection outlives a change of its settings.
  settings?: () => Promise<LinearSettings>;
}

// The connection's settings (connections.config.issues).
export interface LinearSettings {
  // ronin's states mapped to the team's, by id.
  states?: StateMap;
}

const SETTINGS_TTL_MS = 30_000;

const CLOSED: ReadonlySet<LinearStateType> = new Set(['completed', 'canceled', 'duplicate']);

export class LinearIssues implements IssuesIntegration {
  readonly connectionId: string;
  readonly actor: Actor;
  readonly capabilities: Readonly<IssuesCapabilities> = {
    tasks: 'none',
    subWorks: false,
    customStates: true,
    transitions: false,
    webhooks: false,
    proposals: false,
    planning: true,
    personWrites: false,
  };
  private readonly client: LinearClient;
  private readonly teamId: string;
  private readonly blockedLabel: string;
  private readonly pageSize: number;
  private readonly readSettings: () => Promise<LinearSettings>;
  private readonly settingsRead = new Fresh<LinearSettings>(SETTINGS_TTL_MS);
  private team: Promise<{ states: LinearState[]; labels: Array<{ id: string; name: string }> }> | null = null;
  // Its projects (#954).
  readonly projects: ProjectsRead;

  constructor(opts: LinearIssuesOptions) {
    this.connectionId = opts.connectionId;
    this.actor = actorOf(opts.profile, opts.identity);
    this.client = opts.client;
    this.teamId = opts.teamId;
    this.blockedLabel = opts.blockedLabel ?? 'ronin:blocked';
    this.pageSize = opts.pageSize ?? 50;
    this.readSettings = opts.settings ?? (async () => ({}));
    this.projects = new LinearProjects({ connectionId: this.connectionId, client: this.client, teamId: this.teamId, toWork: (n) => this.toWork(n) });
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

    return this.made(work, withMarker(work.body, marker));
  }

  // A person's (#970): with the connection's key, whoever `as` is, since
  // ronin keeps no Linear account of a person's (capabilities.personWrites).
  async createAs(work: NewWork, _as: IdentityRef | null): Promise<ExternalWork> {
    return this.made(work, work.body);
  }

  private async made(work: NewWork, description: string): Promise<ExternalWork> {
    const made = await this.client.request<{ issueCreate: { issue: LinearIssueNode } }>('RoninCreate', Q.create, {
      input: {
        teamId: this.teamId,
        title: work.title,
        description,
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

  // What the team's issues went through (#839): the team's, whatever the project.
  activity(cursor: Cursor | null, opts: ActivityRead): Promise<Page<WorkActivity>> {
    return teamWorkActivity(this.client, this.teamId, cursor, opts);
  }

  async reflectState(ref: ExternalRef, reflection: WorkReflection): Promise<void> {
    const node = await this.node(ref);
    const team = await this.teamOf();
    // A closed one (completed, canceled) stays closed: an open state doesn't reopen it.
    const stays = CLOSED.has(node.state.type) && !isClosingState(reflection.state);
    const target = stays ? null : ((await this.targetFor(reflection.state, node.state, team.states)) ?? null);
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

  async commentAs(ref: ExternalRef, body: string, _as: IdentityRef | null): Promise<ExternalRef> {
    const made = await this.client.request<{ commentCreate: { comment: { id: string; url: string } } }>('RoninComment', Q.comment, {
      input: { issueId: (await this.node(ref)).id, body },
    });
    return { connectionId: this.connectionId, kind: 'comment', id: made.commentCreate.comment.id, url: made.commentCreate.comment.url };
  }

  // To the team's first completed or canceled state, as reflectState's done
  // and discarded; its labels stay.
  async close(ref: ExternalRef, reason: ClosedReason, _as: IdentityRef | null): Promise<boolean> {
    const node = await this.node(ref);
    if (CLOSED.has(node.state.type)) return false;

    const target = await this.targetFor(reason === 'completed' ? 'done' : 'discarded', node.state, (await this.teamOf()).states);
    if (target === undefined) return false;
    if (!target) throw new IntegrationError('no_transition', `Linear: el equipo no tiene un estado ${reason === 'completed' ? 'completado' : 'cancelado'}`);

    await this.client.request('RoninUpdate', Q.update, { id: node.id, input: { stateId: target.id } });
    return true;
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

  // A Linear key is a person's: its assigned are the key's owner's.
  async assigned(opts: { first?: number } = {}): Promise<ExternalWork[]> {
    const data = await this.client.request<{ issues: { nodes: LinearIssueNode[] } }>('RoninAssigned', Q.assigned, {
      team: this.teamId,
      first: opts.first ?? this.pageSize,
    });
    return data.issues.nodes.map((n) => this.toWork(n));
  }

  // An identifier (ENG-12) is read as is; other text goes to Linear's
  // search, in the team. Linear orders by relevance: here, the last changed first.
  async search(query: string, opts: { first?: number } = {}): Promise<ExternalWork[]> {
    const term = query.trim();
    if (!term) return [];

    const first = opts.first ?? this.pageSize;
    let nodes: Array<LinearIssueNode & { team: { id: string } }>;
    if (/^[a-z][a-z0-9]*-\d+$/i.test(term)) {
      const data = await this.client
        .request<{ issue: (LinearIssueNode & { team: { id: string } }) | null }>('RoninByKey', Q.byKey, { id: term.toUpperCase() })
        .catch((error: unknown) => {
          if (error instanceof IntegrationError && error.code === 'not_found') return { issue: null };
          throw error;
        });
      nodes = data.issue ? [data.issue] : [];
    } else {
      const data = await this.client.request<{ searchIssues: { nodes: Array<LinearIssueNode & { team: { id: string } }> } }>('RoninSearch', Q.search, {
        team: this.teamId,
        term,
        first,
      });
      nodes = data.searchIssues.nodes;
    }

    return nodes
      .filter((n) => n.team.id === this.teamId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, first)
      .map((n) => this.toWork(n));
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
      author: n.creator ? { id: n.creator.id, login: n.creator.name } : null,
      createdAt: new Date(n.createdAt),
      blocked: n.labels.nodes.some((l) => l.name === this.blockedLabel),
      url: n.url,
      updatedAt: new Date(n.updatedAt),
    };
  }

  // The team's states, for Ajustes to map ronin's to.
  async statuses(): Promise<TrackerStatuses> {
    return statusesOf((await this.teamOf()).states);
  }

  // The team's state for ronin's: null if there's none to go to, undefined
  // if Ajustes' mapping says it stays.
  private async targetFor(state: WorkState, current: LinearIssueNode['state'], states: LinearState[]): Promise<LinearState | null | undefined> {
    return mappedState((await this.settingsRead.get(this.readSettings)).states, state, current, states);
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
}
