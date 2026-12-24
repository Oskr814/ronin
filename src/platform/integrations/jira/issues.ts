import type { ActorProfile } from '@platform/db/schema.js';
import type { ProjectRef } from '../contract/code.js';
import { actorOf, type Actor, type Cursor, type ExternalRef, type IdempotencyKey, type IdentityRef, type Page, type WriteAttempt } from '../contract/common.js';
import { IntegrationError } from '../contract/errors.js';
import {
  isClosingState,
  type ClosedReason,
  type ExternalWork,
  type IssuesCapabilities,
  type IssuesIntegration,
  type NewWork,
  type WorkComment,
  type WorkReflection,
  type PlacedSpec,
  type TaskView,
  type WorkType,
} from '../contract/issues.js';
import { placeJiraSpec, reflectJiraSubWorks, type JiraSubWorksCore } from './sub-works.js';
import type { SubWorkRef } from '../contract/sub-works.js';
import type { TrackerStatuses } from '../contract/states.js';
import type { ProjectsRead } from '../contract/projects.js';
import { adfToMarkdown, markdownToAdf } from './adf.js';
import { assignablePeople } from './people.js';
import { JiraProjects } from './projects.js';
import { siteOf, type JiraClient } from './client.js';
import { decodeCursor, encodeCursor, jqlMinute, nextPage, quoted, searchIssues, searchWords } from './search.js';
import { FIELDS, PROPERTY, type JiraCommentNode, type JiraIssueNode, type JiraUser } from './types.js';
import { JiraWorkflow, type JiraSettings } from './workflow.js';

// The issues role on JIRA Cloud (#501). A connection covers the issues of
// one project (the workspace's scope, `issues_scope.jira`), with a person's
// e-mail and API token: it writes as them.
//
// Refs: a work is the issue's id (it keeps it if it moves to another
// project), its key is the issue's key (APP-482); a comment is its id.
// ronin's idempotency key rides in an issue property and a comment
// property (`ronin`), which JIRA keeps and doesn't show.
//
// The states move through the workflow's transitions, to the statuses
// Ajustes maps them to, or as states.ts guesses (workflow.ts). A block
// is a label (ronin:blocked by default), and so is a work discarded where
// the project has no canceled status (ronin:discarded): labels don't move
// the state. A closed issue (its status in the done category) stays
// closed: an open state doesn't take it back through the workflow, and it
// keeps ronin:discarded if it has it.

export interface JiraIssuesOptions {
  connectionId: string;
  client: JiraClient;
  // https://<site>.atlassian.net, for the links.
  site: string;
  // The project it covers, by its key.
  project: string;
  // An API token writes as its person: `personal`.
  profile: ActorProfile;
  identity: IdentityRef | null;
  // The account's, for the dates of the JQL (GET /myself).
  timeZone?: string;
  blockedLabel?: string;
  discardedLabel?: string;
  pageSize?: number;
  // What an admin set in Ajustes (#1022), read again as it changes: the
  // connection outlives a change of its settings.
  settings?: () => Promise<JiraSettings>;
}

const ISSUE_KEY = /^[a-z][a-z0-9_]*-\d+$/i;
// How far back create looks for one it made with the key.
const CREATED_LOOKBACK = 100;

export class JiraIssues implements IssuesIntegration {
  readonly connectionId: string;
  readonly actor: Actor;
  readonly capabilities: Readonly<IssuesCapabilities> = {
    tasks: 'none',
    subWorks: true,
    customStates: true,
    transitions: true,
    webhooks: false,
    proposals: false,
    planning: false,
    personWrites: false,
  };
  private readonly client: JiraClient;
  private readonly site: string;
  private readonly project: string;
  private readonly timeZone: string;
  private readonly blockedLabel: string;
  private readonly discardedLabel: string;
  private readonly pageSize: number;
  private readonly workflow: JiraWorkflow;
  // Its epics (#954).
  readonly projects: ProjectsRead;

  // With the account the token is of: who it is and its time zone.
  static async connect(opts: Omit<JiraIssuesOptions, 'identity' | 'timeZone'>): Promise<JiraIssues> {
    const me = await opts.client.request<JiraUser & { timeZone?: string }>('GET', '/rest/api/3/myself');

    return new JiraIssues({
      ...opts,
      identity: { id: me.accountId, ...(me.displayName ? { login: me.displayName } : {}) },
      ...(me.timeZone ? { timeZone: me.timeZone } : {}),
    });
  }

  constructor(opts: JiraIssuesOptions) {
    this.connectionId = opts.connectionId;
    this.actor = actorOf(opts.profile, opts.identity);
    this.client = opts.client;
    this.site = siteOf(opts.site);
    this.project = opts.project;
    this.timeZone = opts.timeZone ?? 'UTC';
    this.blockedLabel = opts.blockedLabel ?? 'ronin:blocked';
    this.discardedLabel = opts.discardedLabel ?? 'ronin:discarded';
    this.pageSize = opts.pageSize ?? 50;
    this.workflow = new JiraWorkflow(this.client, this.project, opts.settings ?? (async () => ({})));
    this.projects = new JiraProjects({
      connectionId: this.connectionId,
      client: this.client,
      site: this.site,
      project: this.project,
      toWork: (n) => this.toWork(n),
    });
  }

  async get(ref: ExternalRef): Promise<ExternalWork> {
    const [node] = await Promise.all([this.node(ref.id), this.workflow.settings()]);

    return this.toWork(node);
  }

  // In the connection's project, as `work.type` or the default type
  // (workTypes). The key rides in the issue's property, and is looked
  // for among the last issues the account created there.
  async create(work: NewWork, key: IdempotencyKey): Promise<ExternalWork> {
    const mine = await searchIssues(this.client, `project = ${quoted(this.project)} AND reporter = currentUser() ORDER BY created DESC`, {
      max: CREATED_LOOKBACK,
      withKey: true,
    });
    const made = mine.issues.find((n) => n.properties?.ronin?.key === key);
    if (made) return this.get({ connectionId: this.connectionId, kind: 'work', id: made.id });

    return this.made(work, [{ key: PROPERTY, value: { key } }]);
  }

  // A person's (#970): with the connection's API token, whoever `as` is,
  // since ronin keeps no JIRA account of a person's (capabilities.personWrites).
  async createAs(work: NewWork, _as: IdentityRef | null): Promise<ExternalWork> {
    return this.made(work, []);
  }

  private async made(work: NewWork, properties: Array<{ key: string; value: { key: IdempotencyKey } }>): Promise<ExternalWork> {
    const created = await this.client.request<{ id: string }>('POST', '/rest/api/3/issue', {
      fields: {
        project: { key: this.project },
        issuetype: { id: await this.workflow.typeFor(work.type) },
        summary: work.title,
        description: markdownToAdf(work.body),
        ...(work.assignee ? { assignee: { accountId: work.assignee.id } } : {}),
      },
      ...(properties.length ? { properties } : {}),
    });

    return this.get({ connectionId: this.connectionId, kind: 'work', id: created.id });
  }

  async updateBody(ref: ExternalRef, body: string): Promise<void> {
    const node = await this.node(ref.id);
    if (adfToMarkdown(node.fields.description) === body) return;

    await this.client.request('PUT', `/rest/api/3/issue/${node.id}`, { fields: { description: markdownToAdf(body) } });
  }

  async changedSince(cursor: Cursor | null): Promise<Page<ExternalWork>> {
    const c = decodeCursor(cursor);
    await this.workflow.settings();
    const since = c.since ? ` AND updated >= ${quoted(jqlMinute(c.since, this.timeZone))}` : '';
    const page = await searchIssues(this.client, `project = ${quoted(this.project)}${since} ORDER BY updated ASC`, {
      max: this.pageSize,
      ...(c.token ? { token: c.token } : {}),
    });
    const { issues, next, hasMore } = nextPage(c, page);

    return { items: issues.map((n) => this.toWork(n)), next: encodeCursor(next), hasMore };
  }

  async reflectState(ref: ExternalRef, reflection: WorkReflection): Promise<void> {
    const node = await this.node(ref.id);
    const stays = node.fields.status.statusCategory.key === 'done' && !isClosingState(reflection.state);
    const moved = stays ? null : await this.workflow.moveTo(node, reflection.state);

    const labels = new Set(node.fields.labels);
    const add: string[] = [];
    const remove: string[] = [];
    const want = (label: string, on: boolean) => {
      if (on && !labels.has(label)) add.push(label);
      if (!on && labels.has(label)) remove.push(label);
    };
    want(this.blockedLabel, reflection.blocked);
    if (moved) want(this.discardedLabel, reflection.state === 'discarded' && !moved.discarded);
    if (!add.length && !remove.length) return;

    await this.client.request('PUT', `/rest/api/3/issue/${node.id}`, {
      update: { labels: [...add.map((l) => ({ add: l })), ...remove.map((l) => ({ remove: l }))] },
    });
  }

  // The oldest first; read whole, by pages of 100.
  async comments(ref: ExternalRef, opts: { last?: number } = {}): Promise<WorkComment[]> {
    // At once: JIRA takes the comments by the issue's id or its key.
    const [node, nodes] = await Promise.all([this.node(ref.id), this.commentNodes(encodeURIComponent(ref.id))]);
    const all = nodes.map((c) => ({
      ref: this.commentRef(node, c),
      author: c.author?.displayName ?? null,
      body: adfToMarkdown(c.body),
      createdAt: new Date(c.created),
    }));

    return opts.last !== undefined ? all.slice(-opts.last) : all;
  }

  async comment(ref: ExternalRef, body: string, key: IdempotencyKey, attempt: WriteAttempt = {}): Promise<ExternalRef> {
    const node = await this.node(ref.id);
    if (!attempt.firstTry) {
      const done = (await this.commentNodes(node.id)).find((c) => c.properties?.some((p) => p.key === PROPERTY && p.value?.key === key));
      if (done) return this.commentRef(node, done);
    }

    const made = await this.client.request<JiraCommentNode>('POST', `/rest/api/3/issue/${node.id}/comment`, {
      body: markdownToAdf(body),
      properties: [{ key: PROPERTY, value: { key } }],
    });

    return this.commentRef(node, made);
  }

  async commentAs(ref: ExternalRef, body: string, _as: IdentityRef | null): Promise<ExternalRef> {
    const node = await this.node(ref.id);
    const made = await this.client.request<JiraCommentNode>('POST', `/rest/api/3/issue/${node.id}/comment`, { body: markdownToAdf(body) });

    return this.commentRef(node, made);
  }

  // Through the workflow's transition to done or discarded, as
  // reflectState; its block stays.
  async close(ref: ExternalRef, reason: ClosedReason, _as: IdentityRef | null): Promise<boolean> {
    const node = await this.node(ref.id);
    if (node.fields.status.statusCategory.key === 'done') return false;

    await this.reflectState(ref, { state: reason === 'completed' ? 'done' : 'discarded', blocked: node.fields.labels.includes(this.blockedLabel) });

    return true;
  }

  // With the detail of every task, the issues of an epic (#1002, sub-works.ts).
  // Without it, JIRA doesn't show them (capabilities.tasks).
  reflectTasks(ref: ExternalRef, tasks: TaskView[], opts?: { assignee?: IdentityRef }): Promise<SubWorkRef[]> {
    return reflectJiraSubWorks(this.subWorksCore(), ref, tasks, opts?.assignee);
  }

  assignable(): Promise<Array<{ id: string; name: string }>> {
    return assignablePeople(this.client, this.project);
  }

  // The spec in the epic of its parts (sub-works.ts, #1141).
  placeSpec(ref: ExternalRef, spec: PlacedSpec): Promise<{ url: string } | null> {
    return placeJiraSpec(this.subWorksCore(), ref, spec);
  }

  // An epic ronin made: through the workflow's transition to done.
  async completeProject(ref: ExternalRef): Promise<void> {
    await this.close(ref, 'completed', null);
  }

  private subWorksCore(): JiraSubWorksCore {
    return {
      connectionId: this.connectionId,
      site: this.site,
      client: this.client,
      project: this.project,
      epicType: () => this.workflow.epicType(),
      defaultType: () => this.workflow.typeFor(undefined),
      close: (r: ExternalRef, why: ClosedReason) => this.close(r, why, null),
    };
  }

  async assign(ref: ExternalRef, who: IdentityRef | null): Promise<void> {
    const node = await this.node(ref.id);
    if ((node.fields.assignee?.accountId ?? null) === (who?.id ?? null)) return;

    await this.client.request('PUT', `/rest/api/3/issue/${node.id}/assignee`, { accountId: who?.id ?? null });
  }

  // JIRA's GitHub integration links a change to the issue its branch, title
  // or description names; ronin itself closes it when the change merges.
  async changeReference(ref: ExternalRef, { closes }: { closes: boolean; project: ProjectRef }): Promise<string> {
    const { key } = await this.node(ref.id);

    return `${closes ? 'Resuelve' : 'Parte de'} ${key}`;
  }

  async openWorks(opts: { first?: number } = {}): Promise<ExternalWork[]> {
    return this.list(`project = ${quoted(this.project)} AND statusCategory != Done ORDER BY updated DESC`, opts.first);
  }

  // An API token is a person's: its assigned are the token owner's.
  async assigned(opts: { first?: number } = {}): Promise<ExternalWork[]> {
    return this.list(`project = ${quoted(this.project)} AND assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC`, opts.first);
  }

  // A key (APP-12) is read as is, if it's the project's; other text goes to
  // JIRA's text search, in the project.
  async search(query: string, opts: { first?: number } = {}): Promise<ExternalWork[]> {
    const q = query.trim();
    if (ISSUE_KEY.test(q)) {
      const node = await this.node(q.toUpperCase()).catch((error: unknown) => {
        if (error instanceof IntegrationError && error.code === 'not_found') return null;
        throw error;
      });
      return node && node.fields.project.key === this.project ? [this.toWork(node)] : [];
    }

    const words = searchWords(q);
    if (!words) return [];

    return this.list(`project = ${quoted(this.project)} AND text ~ ${quoted(words)} ORDER BY updated DESC`, opts.first);
  }

  // An epic's issues or an issue's subtasks, in any project (#1124): JQL's `parent`.
  async children(ref: ExternalRef): Promise<ExternalWork[]> {
    const { key } = await this.node(ref.id);

    return this.list(`parent = ${quoted(key)} ORDER BY created ASC`, 100);
  }

  // A remote link per URL: linking it again updates the one there is.
  async linkChange(ref: ExternalRef, change: { url: string; title: string }): Promise<void> {
    await this.client.request('POST', `/rest/api/3/issue/${ref.id}/remotelink`, { globalId: change.url, object: { url: change.url, title: change.title } });
  }

  async unlinkChange(ref: ExternalRef, url: string): Promise<void> {
    const params = new URLSearchParams({ globalId: url });
    await this.client.request('DELETE', `/rest/api/3/issue/${ref.id}/remotelink?${params}`);
  }

  // A linked pull request merged (#945): forward in its workflow (workflow.ts).
  async advance(ref: ExternalRef): Promise<string | null> {
    return this.workflow.advance(await this.node(ref.id));
  }

  private async list(jql: string, first = this.pageSize): Promise<ExternalWork[]> {
    const page = await searchIssues(this.client, jql, { max: Math.min(first, 100) });

    return page.issues.slice(0, first).map((n) => this.toWork(n));
  }

  private async node(idOrKey: string): Promise<JiraIssueNode> {
    const params = new URLSearchParams({ fields: FIELDS });

    return this.client.request<JiraIssueNode>('GET', `/rest/api/3/issue/${encodeURIComponent(idOrKey)}?${params}`);
  }

  private async commentNodes(issueId: string): Promise<JiraCommentNode[]> {
    const all: JiraCommentNode[] = [];
    for (let startAt = 0; ;) {
      const page = await this.client.request<{ comments: JiraCommentNode[]; total: number }>(
        'GET',
        `/rest/api/3/issue/${issueId}/comment?orderBy=created&expand=properties&maxResults=100&startAt=${startAt}`,
      );
      all.push(...page.comments);
      startAt += page.comments.length;
      if (!page.comments.length || startAt >= page.total) break;
    }

    return all.sort((a, b) => Date.parse(a.created) - Date.parse(b.created));
  }

  private commentRef(node: JiraIssueNode, c: JiraCommentNode): ExternalRef {
    return { connectionId: this.connectionId, kind: 'comment', id: c.id, url: `${this.site}/browse/${node.key}?focusedCommentId=${c.id}` };
  }

  workTypes(): Promise<WorkType[]> {
    return this.workflow.workTypes();
  }

  statuses(): Promise<TrackerStatuses> {
    return this.workflow.statuses();
  }

  private toWork(n: JiraIssueNode): ExternalWork {
    const { status, labels } = n.fields;
    const closed = status.statusCategory.key === 'done';
    const url = `${this.site}/browse/${n.key}`;

    return {
      ref: { connectionId: this.connectionId, kind: 'work', id: n.id, url },
      key: n.key,
      title: n.fields.summary,
      body: adfToMarkdown(n.fields.description),
      status: closed ? 'closed' : 'open',
      stateName: status.name,
      closedReason: closed ? (this.workflow.isDiscarded(status) || labels.includes(this.discardedLabel) ? 'not_planned' : 'completed') : null,
      assignee: n.fields.assignee
        ? { id: n.fields.assignee.accountId, ...(n.fields.assignee.displayName ? { login: n.fields.assignee.displayName } : {}) }
        : null,
      author: n.fields.reporter
        ? { id: n.fields.reporter.accountId, ...(n.fields.reporter.displayName ? { login: n.fields.reporter.displayName } : {}) }
        : null,
      createdAt: new Date(n.fields.created ?? n.fields.updated),
      blocked: labels.includes(this.blockedLabel),
      url,
      updatedAt: new Date(n.fields.updated),
    };
  }
}
