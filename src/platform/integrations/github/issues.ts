import type { ActorProfile, WorkState } from '@platform/db/schema.js';
import { actorOf, type Actor, type Cursor, type ExternalRef, type IdempotencyKey, type IdentityRef, type Page, type WriteAttempt } from '../contract/common.js';
import { IntegrationError } from '../contract/errors.js';
import type { ProjectRef } from '../contract/code.js';
import type {
  ClosedReason,
  ClosedWork,
  ExternalWork,
  IssuesCapabilities,
  IssuesIntegration,
  NewWork,
  TaskView,
  WorkComment,
  WorkEdit,
  WorkReflection,
} from '../contract/issues.js';
import type { ActivityRead, WorkActivity } from '../contract/activity.js';
import type { ProjectsRead } from '../contract/projects.js';
import { GithubProjects } from './projects.js';
import { repoWorkActivity } from './activity.js';
import { withChecklist } from './checklist.js';
import type { GithubClient } from './client.js';
import { close, commentAs, createAs, editAs, type GithubIssuesCore } from './issues/person.js';
import { searchIssues } from './issues/search.js';
import { reflectSubIssues } from './issues/sub-works.js';
import { hasSubWorks, type SubWorkRef } from '../contract/sub-works.js';
import { assigned, closedWorks, openWorks } from './issues/lists.js';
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
// §4, §6, §10). A connection covers every issue of its repos; pull requests
// share the issues' number space and lists, and are left out (they're the
// code role's).
//
// Refs: a work is `owner/repo#N`, which is also its key; a comment is its
// GitHub id. A comment's idempotency key rides in a hidden marker, as in
// GithubCode. GitHub has no states of its own beyond open and closed, and
// ronin doesn't use its labels (#970): a state is reflected only by closing
// the issue (STATES), never by reopening it, and a block isn't shown, the model and
// the dashboard keep it. A work's tasks show as sub-issues when they have
// their detail (#1002), else as the slice checklist of its description
// (checklist.ts).

// What one WorkState looks like on GitHub: open or closed, and why it was
// closed. An open one is how ronin leaves it: reflecting it doesn't reopen
// a closed issue.
interface GithubStateReflection {
  state: 'open' | 'closed';
  // Only when closed; completed if not given.
  reason?: ClosedReason;
}

export const STATES: Record<WorkState, GithubStateReflection> = {
  new: { state: 'open' },
  ready: { state: 'open' },
  in_progress: { state: 'open' },
  in_review: { state: 'open' },
  done: { state: 'closed', reason: 'completed' },
  discarded: { state: 'closed', reason: 'not_planned' },
};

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
      subWorks: true,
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
    this.pageSize = opts.pageSize ?? DEFAULT_PAGE_SIZE;
    this.projects = new GithubProjects({
      connectionId: this.connectionId,
      client: this.client,
      repos: this.repos,
      toWork: (repo, issue) => this.view(repo, issue),
    });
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

  // Closed, or its reason changed, only when it isn't already like that.
  // An open state never reopens it: a person who closed it while a
  // reflection waited (a ready one, seconds after it was created) ended the
  // work, and the model reads that close (ingest.ts). The block isn't shown
  // on GitHub (#970): nothing is written for it.
  async reflectState(ref: ExternalRef, { state }: WorkReflection): Promise<void> {
    const { repo, number } = this.parseRef(ref);
    const want = STATES[state];
    // Read even for an open state: a ref to nothing says not_found.
    const issue = await this.readIssue(repo, number);
    const reason = want.reason ?? 'completed';
    if (want.state === 'open' || (issue.state === 'closed' && reasonOf(issue) === reason)) return;

    await this.client.rest('PATCH', `/repos/${repo.fullName}/issues/${number}`, { state: 'closed', state_reason: reason });
  }

  // With their detail, its sub-issues (#1002, issues/sub-works.ts).
  // Without it, the slice checklist of its description: the lines it had
  // are replaced, the rest of the description stays. Already like that:
  // nothing.
  async reflectTasks(ref: ExternalRef, tasks: TaskView[]): Promise<SubWorkRef[] | void> {
    const { repo, number } = this.parseRef(ref);
    if (hasSubWorks(tasks)) {
      const core = {
        client: this.client,
        connectionId: this.connectionId,
        create: (w: NewWork, k: IdempotencyKey) => this.create(w, k),
        readIssue: (r: Repo, n: number) => this.readIssue(r, n),
      };
      return reflectSubIssues(core, repo, number, tasks, (key) => changeLink(repo, key));
    }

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

  editAs(ref: ExternalRef, edit: WorkEdit, as: IdentityRef | null): Promise<void> {
    return editAs(this, ref, edit, as);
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

  // By pages until `first` aren't pull requests (issues/lists.ts).
  openWorks(opts: { first?: number; project?: ProjectRef } = {}): Promise<ExternalWork[]> {
    return openWorks(this, this.client, opts);
  }

  assigned(opts: { first?: number; project?: ProjectRef } = {}): Promise<ExternalWork[]> {
    return assigned(this, this.client, opts);
  }

  closedWorks(opts: { first?: number; project?: ProjectRef } = {}): Promise<ClosedWork[]> {
    return closedWorks(this, this.client, opts);
  }

  // Issues and pull requests share the numbers: get() of a pull request's
  // is not_found.
  workRef(project: ProjectRef, number: number): ExternalRef {
    const id = `${repoOf(project.repo).fullName}#${number}`;

    return { connectionId: this.connectionId, kind: 'work', id };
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
  // The project's repo, or every repo of the connection's without one. A
  // project names one of its own or one it has the code of (`writable`: a
  // workspace on Linear, whose GitHub issues are still read by number,
  // numbered-issues.ts); without a project, only its own.
  /** @internal */ reposFor(project?: ProjectRef): Repo[] {
    if (!project) return this.repos;

    const repos = this.known.filter((r) => r.fullName.toLowerCase() === project.repo.toLowerCase());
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
      author: issue.user ? { id: String(issue.user.id), login: issue.user.login } : null,
      createdAt: new Date(issue.created_at ?? issue.updated_at),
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
