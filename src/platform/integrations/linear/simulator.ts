import { randomUUID } from 'node:crypto';
import type { LinearReply, LinearTransport, LinearUpload } from './client.js';
import type { LinearStateType } from './queries.js';
import { cycleOp } from './simulator-cycles.js';
import { documentOp, linksOf, projectWorks, type SimDocument, type SimProject } from './simulator-documents.js';

// A Linear in memory, for the issues contract battery and the adapter's own
// tests (#501, §10): one organization with its teams, states, labels,
// people, issues and comments, answering the adapter's named operations
// (linear/issues.ts) as Linear does: the issues read newest first, an
// issue that isn't there as "Entity not found", a rate limit as a 429 with
// its reset. A change moves the clock a second, so each one is later.

interface SimIssue {
  id: string;
  identifier: string;
  teamId: string;
  title: string;
  description: string | null;
  stateId: string;
  assigneeId: string | null;
  labelIds: string[];
  projectId?: string | null;
  cycleId?: string | null;
  // The issue it's a sub-issue of (#1002).
  parentId?: string | null;
  blockedBy?: string[];
  // Who opened it: the API key's owner through issueCreate; nobody known otherwise.
  creatorId?: string | null;
  createdAt: string;
  updatedAt: string;
}

const STATES: Array<{ name: string; type: LinearStateType }> = [
  { name: 'Backlog', type: 'backlog' },
  { name: 'Todo', type: 'unstarted' },
  { name: 'In Progress', type: 'started' },
  { name: 'In Review', type: 'started' },
  { name: 'Done', type: 'completed' },
  { name: 'Canceled', type: 'canceled' },
];

export class LinearSimulator {
  private now = Date.parse('2026-11-16T10:00:00.000Z');
  readonly teams = new Map<
    string,
    {
      id: string;
      key: string;
      states: Array<{ id: string; name: string; type: LinearStateType; position: number }>;
      labels: Array<{ id: string; name: string }>;
      cycles: Array<{ id: string; number: number; name: string | null; startsAt: string; endsAt: string; isActive: boolean }>;
    }
  >();
  readonly projects = new Map<string, SimProject>();
  readonly documents = new Map<string, SimDocument[]>(); // by project (#1141)
  // The workspace's project statuses, as Linear has them by default.
  readonly projectStatuses = [
    { id: 'ps-planned', name: 'Planned', type: 'planned', position: 1 },
    { id: 'ps-backlog', name: 'Backlog', type: 'backlog', position: 0 },
    { id: 'ps-completed', name: 'Completed', type: 'completed', position: 2 },
  ];
  readonly users = new Map<string, { id: string; name: string }>();
  // The person whose API key the adapter uses: Linear's isMe.
  viewerId: string | null = null;
  readonly issues = new Map<string, SimIssue>();
  // By issue, the oldest first. `user`: who wrote it; null for the adapter's
  // own, as the simulator doesn't name the key's owner.
  readonly comments = new Map<string, Array<{ id: string; body: string; url: string; createdAt: string; user: { name: string } | null }>>();
  // By issue, its attachments' URLs and titles, one per URL as in Linear.
  readonly attachments = new Map<string, Map<string, string>>();
  // The URLs Linear's GitHub integration linked on its own: an
  // attachmentLinkURL on one of them is refused, as Linear does.
  readonly integrationLinked = new Set<string>();

  // Linear's GitHub integration links a PR to the issue its branch names.
  linkByIntegration(issueId: string, url: string): void {
    const links = this.attachments.get(issueId) ?? new Map<string, string>();
    links.set(url, url);
    this.attachments.set(issueId, links);
    this.integrationLinked.add(`${issueId} ${url}`);
  }
  // The files put at the URLs fileUpload signed, by their asset's URL.
  readonly files = new Map<string, { name: string; contentType: string; size: number; headers: Record<string, string> }>();
  private readonly signed = new Map<string, { asset: string; name: string; contentType: string; size: number }>();
  // Every operation the adapter sent, by name.
  readonly calls: string[] = [];
  private limitedUntil: number | null = null;

  addTeam(key: string, opts: { review?: boolean } = {}) {
    const id = randomUUID();
    const states = STATES.filter((s) => opts.review !== false || s.name !== 'In Review').map((s, position) => ({ id: randomUUID(), ...s, position }));
    this.teams.set(id, { id, key, states, labels: [], cycles: [] });
    return id;
  }

  // A cycle of the team's, the current one or a coming one.
  addCycle(teamId: string, cycle: { number: number; startsAt: string; endsAt: string; current?: boolean }) {
    const id = randomUUID();
    this.teams
      .get(teamId)!
      .cycles.push({ id, number: cycle.number, name: null, startsAt: cycle.startsAt, endsAt: cycle.endsAt, isActive: Boolean(cycle.current) });
    return id;
  }

  addComment(issueId: string, userId: string, body: string) {
    const id = randomUUID();
    const user = this.users.get(userId)!;
    const comment = { id, body, url: `https://linear.app/northwind/comment/${id}`, createdAt: this.tick(), user: { name: user.name } };
    this.comments.set(issueId, [...(this.comments.get(issueId) ?? []), comment]);
    return comment;
  }

  addUser(name: string) {
    const id = randomUUID();
    this.users.set(id, { id, name });
    return { id, login: name };
  }

  private tick() {
    this.now += 1000;
    return new Date(this.now).toISOString();
  }

  createIssue(teamId: string, input: { title: string; description?: string }) {
    const team = this.teams.get(teamId)!;
    const n = [...this.issues.values()].filter((i) => i.teamId === teamId).length + 1;
    const issue: SimIssue = {
      id: randomUUID(),
      identifier: `${team.key}-${n}`,
      teamId,
      title: input.title,
      description: input.description ?? null,
      stateId: team.states.find((s) => s.type === 'unstarted')!.id,
      assigneeId: null,
      labelIds: [],
      createdAt: new Date(this.now + 1000).toISOString(),
      updatedAt: this.tick(),
    };
    this.issues.set(issue.id, issue);
    return issue;
  }

  editIssue(
    id: string,
    patch: Partial<Pick<SimIssue, 'title' | 'description' | 'stateId' | 'assigneeId' | 'labelIds' | 'projectId' | 'cycleId' | 'parentId'>>,
  ) {
    Object.assign(this.issues.get(id)!, patch, { updatedAt: this.tick() });
  }

  // What Métricas reads of an issue (#839, activity.ts): closed when its
  // state last moved.
  private activityNode(i: SimIssue) {
    const state = this.stateOf(i.id);

    return {
      identifier: i.identifier,
      title: i.title,
      url: `https://linear.app/northwind/issue/${i.identifier}`,
      createdAt: i.createdAt,
      updatedAt: i.updatedAt,
      completedAt: state.type === 'completed' ? i.updatedAt : null,
      canceledAt: state.type === 'canceled' || state.type === 'duplicate' ? i.updatedAt : null,
      state: { type: state.type },
      assignee: i.assigneeId ? this.users.get(i.assigneeId)! : null,
      labels: { nodes: this.teams.get(i.teamId)!.labels.filter((l) => i.labelIds.includes(l.id)) },
    };
  }

  private activityPage(issues: SimIssue[], vars: Record<string, unknown>) {
    const all = issues.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.id.localeCompare(b.id));
    const start = vars.after ? Number(vars.after) : 0;
    const page = all.slice(start, start + (vars.first as number));
    const hasNextPage = start + page.length < all.length;

    return {
      data: {
        issues: { nodes: page.map((i) => this.activityNode(i)), pageInfo: { hasNextPage, endCursor: hasNextPage ? String(start + page.length) : null } },
      },
    };
  }

  stateOf(id: string) {
    const issue = this.issues.get(id)!;
    return this.teams.get(issue.teamId)!.states.find((s) => s.id === issue.stateId)!;
  }

  // The next request is answered with a rate limit; returns the reset it announces.
  rateLimitNext(): Date {
    this.limitedUntil = this.now + 60_000;
    return new Date(this.limitedUntil);
  }

  private node(i: SimIssue) {
    const team = this.teams.get(i.teamId)!;
    const state = team.states.find((s) => s.id === i.stateId)!;
    return {
      id: i.id,
      identifier: i.identifier,
      title: i.title,
      description: i.description,
      url: `https://linear.app/northwind/issue/${i.identifier}`,
      createdAt: i.createdAt,
      updatedAt: i.updatedAt,
      creator: i.creatorId ? (this.users.get(i.creatorId) ?? null) : null,
      state: { id: state.id, name: state.name, type: state.type },
      assignee: i.assigneeId ? this.users.get(i.assigneeId)! : null,
      labels: { nodes: team.labels.filter((l) => i.labelIds.includes(l.id)) },
      cycle: i.cycleId ? { id: i.cycleId } : null,
      team: { id: i.teamId },
    };
  }

  private projectUrl(p: SimProject) {
    return `https://linear.app/northwind/project/${p.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${slugIdOf(p.id)}`;
  }

  projectNode(p: SimProject) {
    const status = this.projectStatuses.find((s) => s.id === p.statusId);
    const issues = [...this.issues.values()].filter((i) => i.projectId === p.id);
    return {
      id: p.id,
      name: p.name,
      description: p.description,
      content: p.content,
      url: this.projectUrl(p),
      status: status ? { name: status.name, type: status.type } : null,
      issues: {
        nodes: issues.map((i) => ({ ...this.node(i), ...linksOf(i, this.attachments.get(i.id)) })),
      },
    };
  }

  // Linear's storage, where the signed URLs point: it takes the file the
  // size it was signed for, once.
  readonly upload: LinearUpload = async (url, headers, data) => {
    const signed = this.signed.get(url);
    if (!signed || signed.size !== data.byteLength || headers['Content-Type'] !== signed.contentType) return 403;
    this.signed.delete(url);
    this.files.set(signed.asset, { name: signed.name, contentType: signed.contentType, size: data.byteLength, headers });
    return 200;
  };

  readonly transport: LinearTransport = async (operation, _query, vars) => {
    this.calls.push(operation);
    const reply = (status: number, body: unknown, headers: Record<string, string> = {}): LinearReply => ({
      status,
      headers: { get: (name) => headers[name.toLowerCase()] ?? null },
      body,
    });
    const notFound = (what: string) =>
      reply(200, { data: null, errors: [{ message: `Entity not found: ${what}`, extensions: { code: 'INPUT_ERROR', type: 'invalid input' } }] });

    if (this.limitedUntil !== null) {
      const reset = this.limitedUntil;
      this.limitedUntil = null;
      return reply(429, { errors: [{ message: 'Rate limit exceeded', extensions: { code: 'RATELIMITED' } }] }, { 'x-ratelimit-requests-reset': String(reset) });
    }

    const id = vars.id as string;
    switch (operation) {
      case 'RoninIssue': {
        const issue = this.issues.get(id);
        return issue ? reply(200, { data: { issue: this.node(issue) } }) : notFound('Issue');
      }
      case 'RoninChildren': {
        const issue = this.issues.get(id);
        const children = [...this.issues.values()].filter((i) => i.parentId === id).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        const node = issue && { id, project: issue.projectId ? { id: issue.projectId } : null, children: { nodes: children.map((c) => this.node(c)) } };
        return reply(200, { data: { issue: node ?? null } });
      }
      case 'RoninChanged': {
        const since = vars.since as string;
        const all = [...this.issues.values()]
          .filter((i) => i.teamId === vars.team && i.updatedAt >= since)
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
        const start = vars.after ? Number(vars.after) : 0;
        const page = all.slice(start, start + (vars.first as number));
        const hasNextPage = start + page.length < all.length;
        return reply(200, {
          data: { issues: { nodes: page.map((i) => this.node(i)), pageInfo: { hasNextPage, endCursor: hasNextPage ? String(start + page.length) : null } } },
        });
      }
      case 'RoninOpen': {
        const open = [...this.issues.values()]
          .filter((i) => i.teamId === vars.team && !['completed', 'canceled', 'duplicate'].includes(this.stateOf(i.id).type))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
          .slice(0, vars.first as number);
        return reply(200, { data: { issues: { nodes: open.map((i) => this.node(i)) } } });
      }
      case 'RoninAssigned': {
        const mine = [...this.issues.values()]
          .filter((i) => i.teamId === vars.team && i.assigneeId !== null && i.assigneeId === this.viewerId)
          .filter((i) => !['completed', 'canceled', 'duplicate'].includes(this.stateOf(i.id).type))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
          .slice(0, vars.first as number);
        return reply(200, { data: { issues: { nodes: mine.map((i) => this.node(i)) } } });
      }
      case 'RoninSearch': {
        const words = (vars.term as string).toLowerCase().split(/\s+/).filter(Boolean);
        const found = [...this.issues.values()]
          .filter((i) => i.teamId === vars.team)
          .filter((i) => words.every((w) => `${i.identifier}\n${i.title}\n${i.description ?? ''}`.toLowerCase().includes(w)))
          .slice(0, vars.first as number);
        return reply(200, { data: { searchIssues: { nodes: found.map((i) => this.node(i)) } } });
      }
      case 'RoninByKey': {
        const issue = [...this.issues.values()].find((i) => i.identifier === id || i.id === id);
        return issue ? reply(200, { data: { issue: this.node(issue) } }) : notFound('Issue');
      }
      case 'RoninActivity':
        return reply(
          200,
          this.activityPage(
            [...this.issues.values()].filter((i) => i.teamId === vars.team && i.updatedAt >= (vars.since as string)),
            vars,
          ),
        );
      case 'RoninActivityOpen':
        return reply(
          200,
          this.activityPage(
            [...this.issues.values()].filter((i) => i.teamId === vars.team && !['completed', 'canceled', 'duplicate'].includes(this.stateOf(i.id).type)),
            vars,
          ),
        );
      case 'RoninFind': {
        const marker = vars.marker as string;
        const found = [...this.issues.values()].filter((i) => i.teamId === vars.team && (i.description ?? '').includes(marker)).slice(0, 1);
        return reply(200, { data: { issues: { nodes: found.map((i) => this.node(i)) } } });
      }
      case 'RoninCreate': {
        const input = vars.input as {
          teamId: string;
          title: string;
          description?: string;
          labelIds?: string[];
          assigneeId?: string;
          projectId?: string;
          cycleId?: string;
          parentId?: string;
        };
        if (!this.teams.has(input.teamId)) return notFound('Team');
        if (input.parentId && !this.issues.has(input.parentId)) return notFound('Issue');
        if (input.projectId && !this.projects.has(input.projectId)) return notFound('Project');
        if (input.cycleId && !this.teams.get(input.teamId)!.cycles.some((c) => c.id === input.cycleId)) return notFound('Cycle');
        const issue = this.createIssue(input.teamId, { title: input.title, description: input.description });
        Object.assign(issue, {
          labelIds: input.labelIds ?? [],
          assigneeId: input.assigneeId ?? null,
          projectId: input.projectId ?? null,
          cycleId: input.cycleId ?? null,
          parentId: input.parentId ?? null,
          creatorId: this.viewerId,
        });
        return reply(200, { data: { issueCreate: { issue: this.node(issue) } } });
      }
      case 'RoninUpload': {
        const file = randomUUID();
        const uploadUrl = `https://storage.example.com/linear/${file}?signature=sim`;
        const asset = `https://uploads.linear.app/sim/${file}/${encodeURIComponent(vars.filename as string)}`;
        this.signed.set(uploadUrl, { asset, name: vars.filename as string, contentType: vars.contentType as string, size: vars.size as number });
        return reply(200, {
          data: { fileUpload: { success: true, uploadFile: { uploadUrl, assetUrl: asset, headers: [{ key: 'x-goog-meta-sim', value: 'ok' }] } } },
        });
      }
      case 'RoninPlanning': {
        const team = this.teams.get(vars.team as string);
        if (!team) return notFound('Team');
        const projects = [...this.projects.values()]
          .filter((p) => p.teamId === team.id)
          .map((p) => {
            const status = this.projectStatuses.find((s) => s.id === p.statusId);
            return {
              id: p.id,
              name: p.name,
              description: p.description,
              content: p.content,
              url: `https://linear.app/northwind/project/${p.id}`,
              status: status ? { name: status.name, type: status.type } : null,
              lead: p.leadId ? { name: this.users.get(p.leadId)!.name } : null,
            };
          });
        const members = [...this.users.values()].map((u) => ({ ...u, active: true }));
        return reply(200, { data: { team: { projects: { nodes: projects }, cycles: { nodes: team.cycles }, members: { nodes: members } } } });
      }
      // A project with its issues (#954): by its id, or the slugId its link ends in.
      case 'RoninProject': {
        const project = [...this.projects.values()].find((p) => p.id === id || slugIdOf(p.id) === id);
        return reply(200, { data: { project: project ? this.projectNode(project) : null } });
      }
      case 'RoninProjectWorks':
      case 'RoninProjectBlockers':
        return reply(200, projectWorks(this, id, vars.after));
      case 'RoninProjects': {
        if (!this.teams.has(vars.team as string)) return reply(200, { data: { team: null } });
        const named = [...this.projects.values()].filter((p) => p.teamId === vars.team && p.name.toLowerCase().includes((vars.name as string).toLowerCase()));
        return reply(200, { data: { team: { projects: { nodes: named.slice(0, vars.first as number).map((p) => this.projectNode(p)) } } } });
      }
      case 'RoninIssueProject': {
        const issue = this.issues.get(id);
        const project = issue?.projectId ? this.projects.get(issue.projectId) : undefined;
        if (!issue) return notFound('Issue');
        return reply(200, { data: { issue: { project: project ? { id: project.id, url: this.projectUrl(project) } : null } } });
      }
      case 'RoninProjectStatuses':
        return reply(200, { data: { projectStatuses: { nodes: this.projectStatuses } } });
      case 'RoninProjectCreate': {
        const input = vars.input as { name: string; description: string; content: string; teamIds: string[]; statusId?: string; leadId?: string };
        const teamId = input.teamIds[0]!;
        if (!this.teams.has(teamId)) return notFound('Team');
        const project: SimProject = {
          id: randomUUID(),
          teamId,
          name: input.name,
          description: input.description,
          content: input.content,
          statusId: input.statusId ?? null,
          leadId: input.leadId ?? null,
        };
        this.projects.set(project.id, project);
        this.tick();
        return reply(200, {
          data: { projectCreate: { success: true, project: { id: project.id, url: `https://linear.app/northwind/project/${project.id}` } } },
        });
      }
      case 'RoninProjectUpdate': {
        const project = this.projects.get(id);
        if (!project) return notFound('Project');
        project.statusId = (vars.input as { statusId: string }).statusId;
        this.tick();
        return reply(200, { data: { projectUpdate: { success: true } } });
      }
      case 'RoninAttach': {
        const issueId = vars.issueId as string;
        if (!this.issues.has(issueId)) return notFound('Issue');
        if (this.integrationLinked.has(`${issueId} ${vars.url as string}`))
          return reply(200, {
            data: null,
            errors: [{ message: 'Unable to create issue attachment', extensions: { code: 'INVALID_INPUT', type: 'invalid input' } }],
          });
        const links = this.attachments.get(issueId) ?? new Map<string, string>();
        links.set(vars.url as string, vars.title as string);
        this.attachments.set(issueId, links);
        return reply(200, { data: { attachmentLinkURL: { success: true } } });
      }
      case 'RoninAttachments': {
        const id = vars.id as string;
        if (!this.issues.has(id)) return notFound('Issue');
        const nodes = [...(this.attachments.get(id)?.keys() ?? [])].map((url) => ({ url }));
        return reply(200, { data: { issue: { attachments: { nodes } } } });
      }
      case 'RoninTeam': {
        const team = this.teams.get(vars.team as string);
        return team ? reply(200, { data: { team: { states: { nodes: team.states }, labels: { nodes: team.labels } } } }) : notFound('Team');
      }
      case 'RoninUpdate': {
        const issue = this.issues.get(id);
        if (!issue) return notFound('Issue');
        const input = vars.input as {
          stateId?: string;
          assigneeId?: string | null;
          labelIds?: string[];
          title?: string;
          description?: string;
          cycleId?: string;
          projectId?: string; // a spec's project (#1141)
        };
        if (input.projectId && !this.projects.has(input.projectId)) return notFound('Project');
        this.editIssue(id, input);
        return reply(200, { data: { issueUpdate: { success: true } } });
      }
      case 'RoninComments': {
        if (!this.issues.has(id)) return notFound('Issue');
        return reply(200, { data: { issue: { comments: { nodes: this.comments.get(id) ?? [] } } } });
      }
      case 'RoninComment': {
        const input = vars.input as { issueId: string; body: string };
        if (!this.issues.has(input.issueId)) return notFound('Issue');
        const id = randomUUID();
        const comment = { id, body: input.body, url: `https://linear.app/northwind/comment/${id}`, createdAt: this.tick(), user: null };
        this.comments.set(input.issueId, [...(this.comments.get(input.issueId) ?? []), comment]);
        return reply(200, { data: { commentCreate: { comment: { id: comment.id, url: comment.url } } } });
      }
      case 'RoninLabel': {
        const input = vars.input as { teamId: string; name: string };
        const label = { id: randomUUID(), name: input.name };
        this.teams.get(input.teamId)!.labels.push(label);
        return reply(200, { data: { issueLabelCreate: { issueLabel: label } } });
      }
      default:
        return reply(
          ...(documentOp(this, operation, vars) ?? cycleOp(this, operation, vars) ?? [400, { errors: [{ message: `operación desconocida: ${operation}` }] }]),
        );
    }
  };
}

// The short id a project's link ends in.
const slugIdOf = (id: string) => id.split('-').pop()!;
