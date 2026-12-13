import type { ActorProfile, WorkState } from '@platform/db/schema.js';
import { actorOf, type Actor, type Cursor, type ExternalRef, type IdempotencyKey, type IdentityRef, type Page, type WriteAttempt } from '../contract/common.js';
import { IntegrationError, isIntegrationError } from '../contract/errors.js';
import type { ProjectRef } from '../contract/code.js';
import type { ClosedReason, ExternalWork, IssuesCapabilities, IssuesIntegration, NewWork, TaskView, WorkComment, WorkReflection } from '../contract/issues.js';
import type { ActivityRead, WorkActivity } from '../contract/activity.js';
import type { ProjectsRead } from '../contract/projects.js';
import { GithubProjects } from './projects.js';
import { repoWorkActivity } from './activity.js';
import { withChecklist } from './checklist.js';
import type { GithubClient } from './client.js';
import { close, commentAs, createAs, type GithubIssuesCore } from './issues/person.js';
import { searchIssues } from './issues/search.js';
import {
  commentOnce,
  commentRef,
  decodeCursor,
  encodeCursor,
  FEED_START,
  keptMarker,
  markerOf,
  withMarker,
  isFeedPosition,
  parseKey,
  readFeed,
  repoOf,
  viewerOf,
  type FeedPosition,
  type Repo,
  type RestComment,
  type RestIssue,
} from './shared.js';

// The issues role on GitHub Issues (#501, S3 step 1, docs/INTEGRATIONS.md
// §4, §6, §10). A connection covers every issue of its repos, labeled
// `ronin` or not; pull requests share the issues' number space and lists,
// and are left out (they're the code role's).
//
// Refs: a work is `owner/repo#N`, which is also its key; a comment is its
// GitHub id. A comment's idempotency key rides in a hidden marker, as in
// GithubCode. GitHub has no states of its own beyond open and closed: ronin's
// state is reflected with labels and with closing or reopening the issue,
// through a mapping per connection (DEFAULT_STATE_MAPPING reproduces today's
// labels), and a block with labels of its own (today's ronin:blocked). A
// work's tasks show as the slice checklist of its description
// (checklist.ts): no sub-issues.

// What one WorkState looks like on GitHub: the labels the issue has, open or
// closed, and why it was closed. Every label some state maps to is the
// mapping's: moving to a state takes off the ones it doesn't have. Any other
// label (a person's) is left alone.
export interface GithubStateReflection {
  labels: string[];
  state: 'open' | 'closed';
  // Only when closed; completed if not given.
  reason?: 'completed' | 'not_planned';
}

export type GithubStateMapping = Record<WorkState, GithubStateReflection>;

// Today's labels (src/platform/config/config.ts LABEL_MANAGED and
// LABEL_STATES): in review keeps ronin:in-progress, as the labels do now (it
// was deduced from the PRs), and discarded is closed without ronin:done.
export const DEFAULT_STATE_MAPPING: GithubStateMapping = {
  new: { labels: ['ronin'], state: 'open' },
  ready: { labels: ['ronin', 'ronin:ready'], state: 'open' },
  in_progress: { labels: ['ronin', 'ronin:in-progress'], state: 'open' },
  in_review: { labels: ['ronin', 'ronin:in-progress'], state: 'open' },
  done: { labels: ['ronin', 'ronin:done'], state: 'closed', reason: 'completed' },
  discarded: { labels: ['ronin'], state: 'closed', reason: 'not_planned' },
};

// The labels of a blocked work that is still open: they take the place of
// its state's, as today, where ronin:blocked replaces ronin:in-progress. A
// closed work shows its state's: a block doesn't reopen it.
export const DEFAULT_BLOCKED_LABELS = ['ronin', 'ronin:blocked'];

// What a person puts on an issue to stack its slices (config's LABEL_STACK_PRS).
const STACK_LABEL = 'ronin:stack-prs';

export interface GithubIssuesOptions {
  connectionId: string;
  // The connection's own credential: an installation token, the bot's or the dev's.
  client: GithubClient;
  profile: ActorProfile;
  // The account that client writes as: id is GitHub's numeric user id.
  identity: IdentityRef;
  // The repos it covers, `owner/repo`: all their issues.
  repos: string[];
  // The repos whose code it is while their issues are another tracker's
  // (a workspace on Linear): a GitHub issue made there (the dashboard's
  // Crear issue, one the model imported) is still a work it writes to, but
  // its feed and its open issues don't read them.
  writable?: string[];
  states?: GithubStateMapping;
  blockedLabels?: string[];
  // Whether the core gets the repos' webhooks; on by default.
  webhooks?: boolean;
  // Items per REST page when reading what changed.
  pageSize?: number;
  // A person's own token, for what they write from the dashboard (createAs,
  // commentAs, close). Throws unauthorized when there's none. Without it,
  // those go with the connection's (capabilities.personWrites).
  clientFor?: (as: IdentityRef) => Promise<GithubClient>;
}

const DEFAULT_PAGE_SIZE = 50;

// What changedSince keeps between reads: where each repo's issues list
// stopped (shared.ts, FeedPosition). A repo that isn't there yet starts from
// the beginning.
interface CursorState {
  v: 1;
  repos: Record<string, FeedPosition>;
}

export class GithubIssues implements IssuesIntegration, GithubIssuesCore {
  readonly connectionId: string;
  readonly actor: Actor;
  readonly capabilities: Readonly<IssuesCapabilities>;

  private readonly client: GithubClient;
  private readonly clientFor: ((as: IdentityRef) => Promise<GithubClient>) | null;
  private readonly repos: Repo[];
  // What it writes to: its repos and the writable ones.
  private readonly known: Repo[];
  private readonly states: GithubStateMapping;
  private readonly blockedLabels: readonly string[];
  // Every label of the mapping, the block's too.
  private readonly mappedLabels: ReadonlySet<string>;
  private readonly pageSize: number;
  // Its parent issues and milestones (#954).
  readonly projects: ProjectsRead;

  constructor(opts: GithubIssuesOptions) {
    this.connectionId = opts.connectionId;
    this.client = opts.client;
    this.clientFor = opts.clientFor ?? null;
    this.actor = actorOf(opts.profile, opts.identity);
    this.capabilities = {
      tasks: 'checklist',
      customStates: false,
      transitions: false,
      webhooks: opts.webhooks ?? true,
      proposals: false,
      planning: false,
      personWrites: this.clientFor !== null,
    };
    this.repos = opts.repos.map(repoOf);
    this.known = [
      ...this.repos,
      ...(opts.writable ?? []).map(repoOf).filter((r) => !this.repos.some((own) => own.fullName.toLowerCase() === r.fullName.toLowerCase())),
    ];
    this.states = opts.states ?? DEFAULT_STATE_MAPPING;
    this.blockedLabels = opts.blockedLabels ?? DEFAULT_BLOCKED_LABELS;
    this.mappedLabels = new Set([...Object.values(this.states).flatMap((s) => s.labels), ...this.blockedLabels]);
    this.pageSize = opts.pageSize ?? DEFAULT_PAGE_SIZE;
    this.projects = new GithubProjects({ connectionId: this.connectionId, client: this.client, repos: this.repos });
  }

  // With a user's token (a service account, the dev's), the identity is
  // whoever GET /user says. An app's connection passes its bot's identity
  // to the constructor.
  static async connect(opts: Omit<GithubIssuesOptions, 'identity'>): Promise<GithubIssues> {
    return new GithubIssues({ ...opts, identity: await viewerOf(opts.client) });
  }

  async get(ref: ExternalRef): Promise<ExternalWork> {
    const { repo, number } = this.parseRef(ref);

    return this.view(repo, await this.readIssue(repo, number));
  }

  // In the project's repo, which has to be one of the connection's. The key
  // rides in a marker at the end of the body; before creating, it's looked
  // for among the last issues this account opened there, which is where a
  // retry finds the one it made.
  async create(work: NewWork, key: IdempotencyKey): Promise<ExternalWork> {
    const repo = this.writableRepo(work.project.repo);
    if (work.assignee && !work.assignee.login)
      throw new IntegrationError('invalid', `GitHub: para asignar hace falta el login de la cuenta ${work.assignee.id}`);

    const marker = markerOf(key);
    const login = this.actor.identity?.login;
    const mine = login ? `&creator=${encodeURIComponent(login)}` : '';
    const { data: recent } = await this.client.rest<RestIssue[]>(
      'GET',
      `/repos/${repo.fullName}/issues?state=all&sort=created&direction=desc&per_page=100${mine}`,
    );
    const made = recent.find((issue) => !issue.pull_request && (issue.body ?? '').includes(marker));
    if (made) return this.view(repo, made);

    const { data } = await this.client.rest<RestIssue>('POST', `/repos/${repo.fullName}/issues`, {
      title: work.title,
      body: withMarker(work.body, marker),
      ...(work.labels?.length ? { labels: work.labels } : {}),
      ...(work.assignee ? { assignees: [work.assignee.login] } : {}),
    });

    return this.view(repo, data);
  }

  async updateBody(ref: ExternalRef, body: string): Promise<void> {
    const { repo, number } = this.parseRef(ref);
    const issue = await this.readIssue(repo, number);
    const next = keptMarker(issue.body ?? '', body);
    if (next === (issue.body ?? '')) return;

    await this.client.rest('PATCH', `/repos/${repo.fullName}/issues/${number}`, { body: next });
  }

  // Every repo, each from where it stopped; hasMore while any has more.
  async changedSince(cursor: Cursor | null): Promise<Page<ExternalWork>> {
    const from = cursor === null ? {} : decodeCursor(cursor, isCursorState).repos;
    const items: ExternalWork[] = [];
    const repos: Record<string, FeedPosition> = {};
    let hasMore = false;

    for (const repo of this.repos) {
      const read = await readFeed(this.client, repo, from[repo.fullName] ?? FEED_START, {
        pageSize: this.pageSize,
        view: async (issue) => (issue.pull_request ? null : this.view(repo, issue)),
        // Nothing changed in the repo since the last read: a 304, which doesn't count against the limit (#548).
        conditional: true,
      });

      items.push(...read.items);
      repos[repo.fullName] = read.position;
      hasMore ||= read.hasMore;
    }

    return { items, next: encodeCursor({ v: 1, repos } satisfies CursorState), hasMore };
  }

  // Only the difference: labels added and taken off one by one (a label a
  // person put meanwhile stays), and the issue closed or reopened. Closing
  // goes after the labels and reopening before them, so the issue is never
  // closed with an open state's label, which today's tick would read as
  // finished.
  //
  // A DELETE per label taken off, on purpose (#548): GitHub's REST has no
  // way to take off several, and the ones that write the whole list (PUT
  // /labels, PATCH with labels) would drop a label a person put between the
  // read and the write. A move takes off one label, two at most.
  async reflectState(ref: ExternalRef, { state, blocked }: WorkReflection): Promise<void> {
    const { repo, number } = this.parseRef(ref);
    const want = this.states[state];
    const labels = blocked && want.state === 'open' ? [...this.blockedLabels] : want.labels;
    const issue = await this.readIssue(repo, number);
    const has = labelsOf(issue);
    const add = labels.filter((l) => !has.includes(l));
    const remove = has.filter((l) => this.mappedLabels.has(l) && !labels.includes(l));
    const reason = want.reason ?? 'completed';
    const close = want.state === 'closed' && (issue.state !== 'closed' || reasonOf(issue) !== reason);
    const reopen = want.state === 'open' && issue.state === 'closed';
    const path = `/repos/${repo.fullName}/issues/${number}`;

    if (reopen) await this.client.rest('PATCH', path, { state: 'open' });
    // Adding a label the repo doesn't have yet creates it.
    if (add.length > 0) await this.client.rest('POST', `${path}/labels`, { labels: add });
    for (const label of remove) {
      await this.client.rest('DELETE', `${path}/labels/${encodeURIComponent(label)}`).catch((e: unknown) => {
        // Someone took it off meanwhile: that's what was wanted.
        if (!isIntegrationError(e, 'not_found')) throw e;
      });
    }
    if (close) await this.client.rest('PATCH', path, { state: 'closed', state_reason: reason });
  }

  // The slice checklist of its description, from the tasks: the lines it
  // had are replaced, the rest of the description stays. Already like
  // that: nothing.
  async reflectTasks(ref: ExternalRef, tasks: TaskView[]): Promise<void> {
    const { repo, number } = this.parseRef(ref);
    const issue = await this.readIssue(repo, number);
    const body = issue.body ?? '';
    const lines = [...tasks]
      .sort((a, b) => a.position - b.position)
      .map((t) => ({ position: t.position, title: t.title, checked: t.state === 'merged', pr: t.change && changeLink(repo, t.change) }));
    const next = withChecklist(body, lines);
    if (next === body) return;

    await this.client.rest('PATCH', `/repos/${repo.fullName}/issues/${number}`, { body: next });
  }

  // The issue's conversation, every page of it: GitHub lists the oldest first.
  async comments(ref: ExternalRef, opts: { last?: number } = {}): Promise<WorkComment[]> {
    const { repo, number } = this.parseRef(ref);
    await this.readIssue(repo, number);

    const all = await this.client.paginate<RestComment>(`/repos/${repo.fullName}/issues/${number}/comments`);
    return (opts.last !== undefined ? all.slice(-opts.last) : all).map((c) => ({
      ref: commentRef(this.connectionId, { id: String(c.id), url: c.html_url }),
      author: c.user?.login ?? null,
      body: c.body ?? '',
      createdAt: new Date(c.created_at ?? 0),
    }));
  }

  async comment(ref: ExternalRef, body: string, key: IdempotencyKey, attempt: WriteAttempt = {}): Promise<ExternalRef> {
    const { repo, number } = this.parseRef(ref);
    await this.readIssue(repo, number);

    return commentRef(this.connectionId, await commentOnce(this.client, repo, number, body, key, attempt));
  }

  // A person's, with their token: issues/person.ts.
  createAs(work: NewWork, as: IdentityRef | null): Promise<ExternalWork> {
    return createAs(this, work, as);
  }

  commentAs(ref: ExternalRef, body: string, as: IdentityRef | null): Promise<ExternalRef> {
    return commentAs(this, ref, body, as);
  }

  close(ref: ExternalRef, reason: ClosedReason, as: IdentityRef | null): Promise<boolean> {
    return close(this, ref, reason, as);
  }

  // GitHub closes the issue with "Closes #N" when the PR merges into the
  // default branch, and links it with any other mention of it. In the same
  // repo, as #N; in another, with its key.
  // The project's open issues (every repo of the connection's without
  // one), the last changed first; pull requests left out.
  // What a repo's issues went through, for Métricas (#839): the issues are
  // a repo's, so it takes `project`.
  async activity(cursor: Cursor | null, opts: ActivityRead & { project?: ProjectRef }): Promise<Page<WorkActivity>> {
    const repo = opts.project && this.repos.find((r) => r.fullName.toLowerCase() === opts.project!.repo.toLowerCase());
    if (!repo) throw new IntegrationError('invalid', `GitHub: esta conexión no lee los issues de ${opts.project?.repo ?? 'todos sus repositorios a la vez'}`);

    return repoWorkActivity(this.client, repo, cursor, opts);
  }

  async openWorks(opts: { first?: number; project?: ProjectRef } = {}): Promise<ExternalWork[]> {
    const first = opts.first ?? 50;
    const works: ExternalWork[] = [];
    for (const repo of this.reposFor(opts.project)) {
      const { data } = await this.client.rest<RestIssue[]>(
        'GET',
        `/repos/${repo.fullName}/issues?state=open&sort=updated&direction=desc&per_page=${Math.min(100, first)}`,
      );
      works.push(...data.filter((issue) => !issue.pull_request).map((issue) => this.view(repo, issue)));
    }
    return works.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()).slice(0, first);
  }

  // GitHub assigns people by login, never an app's bot: with an app, none.
  async assigned(opts: { first?: number; project?: ProjectRef } = {}): Promise<ExternalWork[]> {
    const login = this.actor.profile === 'app' ? null : this.actor.identity?.login;
    if (!login) return [];

    const first = opts.first ?? 50;
    const works: ExternalWork[] = [];
    for (const repo of this.reposFor(opts.project)) {
      const { data } = await this.client.rest<RestIssue[]>(
        'GET',
        `/repos/${repo.fullName}/issues?state=open&assignee=${encodeURIComponent(login)}&sort=updated&direction=desc&per_page=${Math.min(100, first)}`,
      );
      works.push(...data.filter((issue) => !issue.pull_request).map((issue) => this.view(repo, issue)));
    }

    return works.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()).slice(0, first);
  }

  // A number (#12, or owner/repo#12) is read in each repo; other text goes
  // to GitHub's issue search, in the connection's repos (issues/search.ts).
  search(query: string, opts: { first?: number; project?: ProjectRef } = {}): Promise<ExternalWork[]> {
    return searchIssues(this, this.client, query, opts);
  }

  async changeReference(ref: ExternalRef, { closes, project }: { closes: boolean; project: ProjectRef }): Promise<string> {
    const { repo, number } = this.parseRef(ref);
    // It has to be an issue that's there, not a PR.
    await this.readIssue(repo, number);
    const link = repo.fullName.toLowerCase() === project.repo.toLowerCase() ? `#${number}` : `${repo.fullName}#${number}`;

    return closes ? `Closes ${link}` : `Parte de ${link}`;
  }

  // GitHub assigns by login: a person without one is invalid (ronin keeps
  // the login of every GitHub account it knows, identity_accounts.login).
  // The assignees are replaced, so `who` ends up the only one.
  async assign(ref: ExternalRef, who: IdentityRef | null): Promise<void> {
    const { repo, number } = this.parseRef(ref);
    if (who && !who.login) throw new IntegrationError('invalid', `GitHub: para asignar hace falta el login de la cuenta ${who.id}`);

    const issue = await this.readIssue(repo, number);
    const assignees = issue.assignees ?? [];
    const already = who ? assignees.length === 1 && String(assignees[0]!.id) === who.id : assignees.length === 0;
    if (already) return;

    const { data } = await this.client.rest<RestIssue>('PATCH', `/repos/${repo.fullName}/issues/${number}`, { assignees: who ? [who.login] : [] });

    // GitHub leaves out, without an error, whoever can't be assigned in the repo.
    if (who && !(data.assignees ?? []).some((a) => String(a.id) === who.id)) {
      throw new IntegrationError('invalid', `GitHub: ${who.login} no se puede asignar en ${repo.fullName}`);
    }
  }

  /** @internal */ async clientOf(as: IdentityRef | null): Promise<GithubClient> {
    return as && this.clientFor ? this.clientFor(as) : this.client;
  }

  /** @internal */ writableRepo(name: string): Repo {
    const repo = this.known.find((r) => r.fullName.toLowerCase() === name.toLowerCase());
    if (!repo) throw new IntegrationError('invalid', `GitHub: ${name} no es un repositorio de la conexión ${this.connectionId}`);

    return repo;
  }

  // A pull request's number is not_found: it isn't a work.
  // The project's repo, or every repo of the connection's without one.
  /** @internal */ reposFor(project?: ProjectRef): Repo[] {
    if (!project) return this.repos;

    const repos = this.repos.filter((r) => r.fullName.toLowerCase() === project.repo.toLowerCase());
    if (!repos.length) throw new IntegrationError('invalid', `GitHub: ${project.repo} no es un repositorio de la conexión ${this.connectionId}`);

    return repos;
  }

  /** @internal */ async readIssue(repo: Repo, number: number): Promise<RestIssue> {
    const { data } = await this.client.rest<RestIssue>('GET', `/repos/${repo.fullName}/issues/${number}`);
    if (data.pull_request) throw new IntegrationError('not_found', `GitHub: ${repo.fullName}#${number} es un pull request, no un issue`);

    return data;
  }

  /** @internal */ view(repo: Repo, issue: RestIssue): ExternalWork {
    const id = `${repo.fullName}#${issue.number}`;
    const first = issue.assignees?.[0];

    return {
      ref: { connectionId: this.connectionId, kind: 'work', id, url: issue.html_url },
      key: id,
      title: issue.title,
      body: issue.body ?? '',
      status: issue.state,
      stateName: issue.state,
      closedReason: issue.state === 'closed' ? reasonOf(issue) : null,
      assignee: first ? { id: String(first.id), login: first.login } : null,
      blocked: this.blockedLabels.every((l) => labelsOf(issue).includes(l)),
      stacked: labelsOf(issue).includes(STACK_LABEL),
      url: issue.html_url,
      updatedAt: new Date(issue.updated_at),
    };
  }

  // A work of one of the connection's repos; anything else isn't there for it.
  /** @internal */ parseRef(ref: ExternalRef): { repo: Repo; number: number } {
    const key = ref.connectionId === this.connectionId && ref.kind === 'work' ? parseKey(ref.id) : null;
    const repo = key && this.known.find((r) => r.fullName.toLowerCase() === key.repo.fullName.toLowerCase());
    if (!key || !repo) throw new IntegrationError('not_found', `GitHub: ${ref.kind} ${ref.id} no es un issue de la conexión ${this.connectionId}`);

    return { repo, number: key.number };
  }
}

// A change of the same repo as `#N`, which GitHub links; of another, its key.
function changeLink(repo: Repo, key: string): string {
  const parsed = parseKey(key);

  return parsed && parsed.repo.fullName.toLowerCase() === repo.fullName.toLowerCase() ? `#${parsed.number}` : key;
}

function labelsOf(issue: RestIssue): string[] {
  return issue.labels.map((l) => (typeof l === 'string' ? l : l.name));
}

// Closed as a duplicate is closed without doing it; closed without a
// reason (issues closed before GitHub had them) is done, as GitHub shows it.
function reasonOf(issue: RestIssue): ClosedReason {
  return issue.state_reason === 'not_planned' || issue.state_reason === 'duplicate' ? 'not_planned' : 'completed';
}

function isCursorState(state: unknown): state is CursorState {
  if (typeof state !== 'object' || state === null) return false;

  const { v, repos } = state as Partial<CursorState>;

  return v === 1 && typeof repos === 'object' && repos !== null && Object.values(repos).every(isFeedPosition);
}
