import type { AdfNode } from './adf.js';
import type { JiraReply, JiraTransport } from './client.js';
import type { JiraCategory } from './types.js';

// A JIRA Cloud in memory, for the issues contract battery and the
// adapter's own tests (#501): one site with its projects, a workflow of
// statuses, people, issues with their properties, comments and remote
// links, answering the REST paths the adapter uses (jira/issues.ts) as
// JIRA does. Its JQL is the subset the adapter writes. The account of the
// token is in UTC. A change moves the clock a second, so each one is later.

interface SimStatus {
  id: string;
  name: string;
  category: JiraCategory;
}

interface SimIssue {
  id: string;
  key: string;
  project: string;
  summary: string;
  description: AdfNode | null;
  statusId: string;
  assignee: string | null;
  reporter: string;
  labels: string[];
  property: { key?: string } | null;
  // The issue type's id it was created as (#1022).
  type?: string;
  // The key of the epic it's in (#1002).
  parent?: string | null;
  // The keys of the issues it's blocked by (#1146).
  blockedBy?: string[];
  created: string;
  updated: string;
}

interface SimComment {
  id: string;
  body: AdfNode;
  author: string;
  created: string;
  property: { key?: string } | null;
}

// A team-managed project's workflow, as JIRA makes it in Spanish.
const STATUSES: SimStatus[] = [
  { id: '10001', name: 'Tareas por hacer', category: 'new' },
  { id: '10002', name: 'En curso', category: 'indeterminate' },
  { id: '10003', name: 'En revisión', category: 'indeterminate' },
  { id: '10004', name: 'Finalizada', category: 'done' },
];

// The project's issue types.
const TYPES = [
  { id: '1', name: 'Epic', subtask: false, hierarchyLevel: 1 },
  { id: '2', name: 'Historia', subtask: false, hierarchyLevel: 0 },
  { id: '3', name: 'Tarea', subtask: false, hierarchyLevel: 0 },
  { id: '4', name: 'Subtarea', subtask: true, hierarchyLevel: -1 },
];

export class JiraSimulator {
  private now = Date.parse('2026-11-16T10:00:00.000Z');
  private nextId = 10_000;
  private limitedUntil: number | null = null;
  readonly site = 'https://northwind.atlassian.net';
  readonly statuses: SimStatus[];
  readonly users = new Map<string, { accountId: string; displayName: string }>();
  readonly issues = new Map<string, SimIssue>();
  readonly comments = new Map<string, SimComment[]>();
  readonly remoteLinks = new Map<string, Map<string, string>>();
  readonly projects = new Set<string>();
  // Statuses only some issue types' workflows have, by name: their type ids.
  readonly onlyFor = new Map<string, string[]>();
  // Transitions the workflow doesn't have, as "from status name → to status name".
  readonly forbidden = new Set<string>();
  // Whose token the adapter uses.
  viewer: string;
  // Every request the adapter sent, as "METHOD path".
  readonly requests: string[] = [];

  constructor(opts: { review?: boolean; canceled?: boolean } = {}) {
    this.statuses = STATUSES.filter((s) => opts.review !== false || s.category !== 'indeterminate' || !/revisi/.test(s.name));
    if (opts.canceled) this.statuses.push({ id: '10005', name: 'Cancelada', category: 'done' });
    this.viewer = this.addUser('ronin').id;
  }

  // A status of the project's own, in the workflow of `types` (ids) or of all.
  addStatus(name: string, category: JiraCategory, types?: string[]): SimStatus {
    const status = { id: String(20_001 + this.statuses.length), name, category };
    this.statuses.push(status);
    if (types) this.onlyFor.set(name, types);

    return status;
  }

  addProject(key: string): void {
    this.projects.add(key);
  }

  addUser(name: string): { id: string; login: string } {
    const accountId = `acc-${name.toLowerCase()}-${this.nextId++}`;
    this.users.set(accountId, { accountId, displayName: name });
    return { id: accountId, login: name };
  }

  // A person creates an issue in JIRA.
  createIssue(project: string, input: { summary: string; description?: string; by?: string }): SimIssue {
    const n = [...this.issues.values()].filter((i) => i.project === project).length + 1;
    const at = this.tick();
    const issue: SimIssue = {
      id: String(this.nextId++),
      key: `${project}-${n}`,
      project,
      summary: input.summary,
      description: input.description ? doc(input.description) : null,
      statusId: this.statuses[0]!.id,
      assignee: null,
      reporter: input.by ?? this.viewer,
      labels: [],
      property: null,
      created: at,
      updated: at,
    };
    this.issues.set(issue.id, issue);
    return issue;
  }

  edit(id: string, patch: Partial<Pick<SimIssue, 'summary' | 'assignee' | 'labels' | 'statusId'>>): void {
    Object.assign(this.issues.get(id)!, patch);
    this.touch(id);
  }

  statusOf(id: string): SimStatus {
    return this.statuses.find((s) => s.id === this.issues.get(id)!.statusId)!;
  }

  statusNamed(name: string): SimStatus {
    return this.statuses.find((s) => s.name === name)!;
  }

  // A person comments in JIRA.
  addComment(issueId: string, author: string, body: string): void {
    this.comments.set(issueId, [
      ...(this.comments.get(issueId) ?? []),
      { id: String(this.nextId++), body: doc(body), author, created: this.tick(), property: null },
    ]);
    this.touch(issueId);
  }

  // The next request is answered with a rate limit; returns the reset it announces.
  rateLimitNext(): Date {
    this.limitedUntil = this.now + 60_000;
    return new Date(this.limitedUntil);
  }

  private tick(): string {
    this.now += 1000;
    return new Date(this.now).toISOString();
  }

  private touch(id: string): void {
    this.issues.get(id)!.updated = this.tick();
  }

  private find(idOrKey: string): SimIssue | undefined {
    return this.issues.get(idOrKey) ?? [...this.issues.values()].find((i) => i.key === idOrKey);
  }

  private issueJson(i: SimIssue, withKey: boolean) {
    const status = this.statusOf(i.id);
    const assignee = i.assignee ? this.users.get(i.assignee)! : null;
    return {
      id: i.id,
      key: i.key,
      fields: {
        summary: i.summary,
        description: i.description,
        status: { id: status.id, name: status.name, statusCategory: { key: status.category } },
        assignee,
        reporter: this.users.get(i.reporter) ?? null,
        labels: [...i.labels],
        created: i.created.replace('Z', '+0000'),
        updated: i.updated.replace('Z', '+0000'),
        project: { key: i.project },
        issuelinks: (i.blockedBy ?? []).map((key) => ({
          type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
          inwardIssue: { id: this.find(key)!.id, key },
        })),
        issuetype: { id: i.type ?? '3', hierarchyLevel: TYPES.find((t) => t.id === (i.type ?? '3'))?.hierarchyLevel ?? 0 },
        ...(i.parent ? { parent: { key: i.parent, fields: { issuetype: { hierarchyLevel: 1 } } } } : {}),
      },
      ...(withKey ? { properties: i.property ? { ronin: i.property } : {} } : {}),
    };
  }

  readonly transport: JiraTransport = async (method, path, body) => {
    this.requests.push(`${method} ${path}`);
    const url = new URL(path, this.site);
    const reply = (status: number, json: unknown = null, headers: Record<string, string> = {}): JiraReply => ({
      status,
      headers: { get: (name) => headers[name.toLowerCase()] ?? null },
      body: json,
    });
    const missing = () => reply(404, { errorMessages: ['La incidencia no existe o no tienes permiso para verla.'], errors: {} });

    if (this.limitedUntil !== null) {
      const reset = new Date(this.limitedUntil).toISOString();
      this.limitedUntil = null;
      return reply(429, { errorMessages: ['Rate limit exceeded'] }, { 'x-ratelimit-reset': reset, 'retry-after': '60' });
    }

    const b = (body ?? {}) as Record<string, any>;
    const p = url.pathname;
    let m: RegExpExecArray | null;

    if (method === 'GET' && p === '/rest/api/3/myself') return reply(200, { ...this.users.get(this.viewer), timeZone: 'UTC' });
    if (method === 'GET' && p === '/rest/api/3/user/assignable/search') {
      if (!this.projects.has(url.searchParams.get('project') ?? '')) return reply(404, { errorMessages: ['No project could be found'] });
      const startAt = Number(url.searchParams.get('startAt') ?? 0);
      return reply(200, [...this.users.values()].slice(startAt, startAt + Number(url.searchParams.get('maxResults') ?? 50)));
    }
    if (method === 'GET' && p === '/rest/api/3/project/search')
      return reply(200, { values: [...this.projects].sort().map((key) => ({ key, name: `Proyecto ${key}` })), isLast: true });
    if (method === 'GET' && (m = /^\/rest\/api\/3\/issue\/createmeta\/([^/]+)\/issuetypes$/.exec(p))) {
      if (!this.projects.has(decodeURIComponent(m[1]!))) return reply(404, { errorMessages: ['No project could be found'] });
      return reply(200, { issueTypes: TYPES });
    }
    if (method === 'GET' && (m = /^\/rest\/api\/3\/project\/([^/]+)\/statuses$/.exec(p))) {
      if (!this.projects.has(decodeURIComponent(m[1]!))) return reply(404, { errorMessages: ['No project could be found'] });
      return reply(
        200,
        TYPES.map((t) => ({
          id: t.id,
          name: t.name,
          subtask: t.subtask,
          statuses: this.statuses
            .filter((st) => this.onlyFor.get(st.name)?.includes(t.id) ?? true)
            .map((st) => ({ id: st.id, name: st.name, statusCategory: { key: st.category } })),
        })),
      );
    }
    if (method === 'GET' && p === '/rest/api/3/search/jql') return reply(200, this.search(url.searchParams));
    if (method === 'POST' && p === '/rest/api/3/issue') {
      const project = b.fields?.project?.key as string;
      if (!this.projects.has(project)) return reply(400, { errorMessages: [], errors: { project: 'Specify a valid project ID or key' } });
      if (!['1', '2', '3'].includes(b.fields?.issuetype?.id)) return reply(400, { errors: { issuetype: 'Specify a valid issue type' } });
      const parent = b.fields.parent?.key ? this.find(b.fields.parent.key) : null;
      if (b.fields.parent && (b.fields.issuetype.id === '1' || parent?.type !== '1'))
        return reply(400, { errors: { parent: 'El padre tiene que ser un épico' } });
      const who = b.fields.assignee?.accountId;
      if (who && !this.users.has(who)) return reply(400, { errors: { assignee: 'El usuario no se puede asignar' } });
      const labels = (b.fields.labels ?? []) as string[];
      if (labels.some((l) => /\s/.test(l))) return reply(400, { errors: { labels: 'Labels cannot contain spaces' } });
      const issue = this.createIssue(project, { summary: b.fields.summary, by: this.viewer });
      issue.description = b.fields.description ?? null;
      issue.labels = labels;
      issue.assignee = b.fields.assignee?.accountId ?? null;
      issue.property = (b.properties ?? []).find((x: { key: string }) => x.key === 'ronin')?.value ?? null;
      issue.type = b.fields.issuetype.id;
      issue.parent = parent?.key ?? null;
      return reply(201, { id: issue.id, key: issue.key });
    }

    if (!(m = /^\/rest\/api\/3\/issue\/([^/]+)(\/.*)?$/.exec(p))) return reply(404, { errorMessages: [`ruta desconocida: ${method} ${p}`] });
    const issue = this.find(decodeURIComponent(m[1]!));
    if (!issue) return missing();
    const sub = m[2] ?? '';

    if (method === 'GET' && sub === '') return reply(200, this.issueJson(issue, url.searchParams.get('properties') === 'ronin'));
    if (method === 'PUT' && sub === '') {
      if (b.fields?.description !== undefined) issue.description = b.fields.description;
      if (b.fields?.summary !== undefined) issue.summary = b.fields.summary;
      if (b.fields?.parent !== undefined) issue.parent = b.fields.parent?.key ?? null;
      for (const op of (b.update?.labels ?? []) as Array<{ add?: string; remove?: string }>) {
        if (op.add && !issue.labels.includes(op.add)) issue.labels.push(op.add);
        if (op.remove) issue.labels = issue.labels.filter((l) => l !== op.remove);
      }
      this.touch(issue.id);
      return reply(204);
    }
    if (method === 'PUT' && sub === '/assignee') {
      const id = b.accountId as string | null;
      if (id !== null && !this.users.has(id)) return reply(400, { errorMessages: ['El usuario no se puede asignar'] });
      issue.assignee = id;
      this.touch(issue.id);
      return reply(204);
    }
    if (method === 'GET' && sub === '/transitions') return reply(200, { transitions: this.transitionsOf(issue) });
    if (method === 'POST' && sub === '/transitions') {
      const to = this.transitionsOf(issue).find((t) => t.id === b.transition?.id);
      if (!to) return reply(400, { errorMessages: ['La transición no es válida para esta incidencia.'] });
      issue.statusId = to.to.id;
      this.touch(issue.id);
      return reply(204);
    }
    if (method === 'GET' && sub === '/comment') {
      const all = this.comments.get(issue.id) ?? [];
      const startAt = Number(url.searchParams.get('startAt') ?? 0);
      const max = Number(url.searchParams.get('maxResults') ?? 50);
      const expand = url.searchParams.get('expand') === 'properties';
      return reply(200, {
        startAt,
        total: all.length,
        comments: all.slice(startAt, startAt + max).map((c) => ({
          id: c.id,
          body: c.body,
          author: this.users.get(c.author),
          created: c.created,
          ...(expand ? { properties: c.property ? [{ key: 'ronin', value: c.property }] : [] } : {}),
        })),
      });
    }
    if (method === 'POST' && sub === '/comment') {
      const comment: SimComment = {
        id: String(this.nextId++),
        body: b.body,
        author: this.viewer,
        created: this.tick(),
        property: (b.properties ?? []).find((x: { key: string }) => x.key === 'ronin')?.value ?? null,
      };
      this.comments.set(issue.id, [...(this.comments.get(issue.id) ?? []), comment]);
      this.touch(issue.id);
      return reply(201, { id: comment.id, body: comment.body, created: comment.created, author: this.users.get(this.viewer) });
    }
    if (method === 'POST' && sub === '/remotelink') {
      const links = this.remoteLinks.get(issue.id) ?? new Map<string, string>();
      const created = !links.has(b.globalId);
      links.set(b.globalId, b.object.title);
      this.remoteLinks.set(issue.id, links);
      return reply(created ? 201 : 200, { id: links.size });
    }
    if (method === 'DELETE' && sub === '/remotelink') {
      this.remoteLinks.get(issue.id)?.delete(url.searchParams.get('globalId') ?? '');
      return reply(204);
    }

    return reply(404, { errorMessages: [`ruta desconocida: ${method} ${p}`] });
  };

  // Every status the workflow reaches from the issue's, but the forbidden ones.
  private transitionsOf(issue: SimIssue) {
    const from = this.statusOf(issue.id);
    return this.statuses
      .filter((s) => s.id !== from.id && !this.forbidden.has(`${from.name} → ${s.name}`))
      .map((s) => ({ id: `t${s.id}`, name: s.name, to: { id: s.id, name: s.name, statusCategory: { key: s.category } } }));
  }

  // The JQL the adapter writes: clauses joined by AND, then ORDER BY.
  private search(params: URLSearchParams) {
    const [where, order] = (params.get('jql') ?? '').split(/\s+ORDER BY\s+/i);
    const clauses = where!.split(/\s+AND\s+/);
    let found = [...this.issues.values()];

    for (const clause of clauses) {
      let m: RegExpExecArray | null;
      if ((m = /^project = "(.+)"$/.exec(clause))) found = found.filter((i) => i.project === m![1]);
      else if ((m = /^parent = "(.+)"$/.exec(clause))) found = found.filter((i) => i.parent === m![1]);
      else if ((m = /^issuetype = "(.+)"$/.exec(clause))) found = found.filter((i) => (i.type ?? '3') === m![1]);
      else if (clause === 'statusCategory != Done') found = found.filter((i) => this.statusOf(i.id).category !== 'done');
      else if (clause === 'assignee = currentUser()') found = found.filter((i) => i.assignee === this.viewer);
      else if (clause === 'reporter = currentUser()') found = found.filter((i) => i.reporter === this.viewer);
      else if ((m = /^updated >= "(\d{4}-\d\d-\d\d \d\d:\d\d)"$/.exec(clause))) {
        const from = new Date(`${m[1]!.replace(' ', 'T')}:00.000Z`).toISOString();
        found = found.filter((i) => i.updated >= from);
      } else if ((m = /^text ~ "(.*)"$/.exec(clause))) {
        const words = m[1]!.toLowerCase().split(/\s+/).filter(Boolean);
        const text = (i: SimIssue) =>
          [i.summary, JSON.stringify(i.description ?? ''), ...(this.comments.get(i.id) ?? []).map((c) => JSON.stringify(c.body))].join('\n').toLowerCase();
        found = found.filter((i) => words.every((w) => text(i).includes(w)));
      } else throw new Error(`simulador de JIRA: JQL que no entiende: ${clause}`);
    }

    const [field, dir] = (order ?? 'created DESC').split(/\s+/);
    const by = field === 'updated' ? 'updated' : 'created';
    found.sort((a, b) => (a[by].localeCompare(b[by]) || Number(a.id) - Number(b.id)) * (dir === 'ASC' ? 1 : -1));

    const max = Number(params.get('maxResults') ?? 50);
    const start = Number(params.get('nextPageToken') ?? 0);
    const page = found.slice(start, start + max);
    const more = start + page.length < found.length;
    const withKey = params.get('properties') === 'ronin';

    return { issues: page.map((i) => this.issueJson(i, withKey)), ...(more ? { nextPageToken: String(start + page.length) } : {}), isLast: !more };
  }
}

function doc(text: string): AdfNode {
  return { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] } as AdfNode;
}
