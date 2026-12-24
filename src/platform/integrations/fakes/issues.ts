import { currentCycleOf, plannedOf } from './issues/planned.js';
import type { WorkState } from '@platform/db/schema.js';
import type { Actor, Cursor, ExternalRef, IdempotencyKey, IdentityRef, Page, WriteAttempt } from '../contract/common.js';
import { IntegrationError } from '../contract/errors.js';
import type { ProjectRef } from '../contract/code.js';
import {
  isClosingState,
  type ClosedReason,
  type ClosedWork,
  type ExternalWork,
  type IssuesCapabilities,
  type IssuesIntegration,
  type NewWork,
  type Planning,
  type Proposal,
  type TaskView,
  type WorkComment,
  type WorkEdit,
  type WorkReflection,
} from '../contract/issues.js';
import { ChangeLog, Failures, FakeClock, fakeActor, notFound, type Clock, type FakeOptions } from './common.js';
import { FakeIssuesWorld } from './issues/world.js';
import { reflectSubWorks } from './issues/sub-works.js';
import { hasSubWorks, type SubWorkRef } from '../contract/sub-works.js';
import type { StoredWork } from './issues/types.js';

export { FakeIssuesWorld };

// An in-memory tracker that keeps the issues contract (#501, §10). The core's
// tests play the people and the outside world with `world`, and make the
// next call fail with `failures`. Its capabilities and actor are options,
// so the core can be tested against a tracker that doesn't show tasks, with JIRA's
// transitions, or writing as the dev.

export interface FakeIssuesOptions extends FakeOptions<IssuesCapabilities> {
  keyPrefix?: string;
  // The tracker's state for each of ronin's. By default, Linear-like names
  // with customStates, and open/closed without them.
  stateMap?: Partial<Record<WorkState, string>>;
  // With capabilities.transitions: which states each state can move to. By
  // default any open state reaches any state, and a closed one none.
  // Reflecting an open state never reopens a closed work, with
  // transitions or without them (the contract's reflectState).
  transitions?: Record<string, string[]>;
  // The state a new work starts in.
  initialState?: string;
  // Keeps images of its own, as Linear does: uploadImage exists.
  images?: boolean;
  // With capabilities.planning: the projects, cycles and people it starts with.
  planning?: Planning;
  // Whether it shows a block (Linear's and JIRA's label); on by default.
  // Off, as GitHub Issues: a work it reads doesn't say, and reflecting one
  // writes nothing of it.
  blocks?: boolean;
}

const CUSTOM_STATES: Record<WorkState, string> = {
  new: 'Backlog',
  ready: 'Todo',
  in_progress: 'In Progress',
  in_review: 'In Review',
  done: 'Done',
  discarded: 'Canceled',
};

const OPEN_CLOSED: Record<WorkState, string> = {
  new: 'open',
  ready: 'open',
  in_progress: 'open',
  in_review: 'open',
  done: 'closed',
  discarded: 'closed (not planned)',
};

const DEFAULT_CAPS: IssuesCapabilities = {
  tasks: 'subtasks',
  subWorks: true,
  customStates: true,
  transitions: false,
  webhooks: true,
  proposals: false,
  planning: false,
  personWrites: true,
};

export class FakeIssues implements IssuesIntegration {
  readonly connectionId: string;
  readonly actor: Actor;
  readonly capabilities: Readonly<IssuesCapabilities>;
  readonly failures = new Failures();
  readonly world: FakeIssuesWorld;
  readonly reflectTasks?: IssuesIntegration['reflectTasks'];
  readonly proposals?: IssuesIntegration['proposals'];
  readonly uploadImage?: IssuesIntegration['uploadImage'];
  readonly planning?: IssuesIntegration['planning'];
  readonly createProject?: IssuesIntegration['createProject'];
  readonly setCycle?: IssuesIntegration['setCycle'];
  readonly currentCycle?: IssuesIntegration['currentCycle'];
  readonly plannedWorks?: IssuesIntegration['plannedWorks'];
  // With planning: its projects, the ones ronin made with the key it made them with.
  readonly plan: Planning & { made: Map<IdempotencyKey, Planning['projects'][number] & { content: string; url: string }> } = {
    projects: [],
    cycles: [],
    people: [],
    made: new Map(),
  };
  // What uploadImage kept, by its URL.
  readonly images = new Map<string, { name: string; contentType: string; size: number }>();

  private readonly clock: Clock;
  private readonly log = new ChangeLog();
  private readonly works = new Map<string, StoredWork>();
  private readonly proposalList: (Proposal & { seq: number })[] = [];
  private readonly stateMap: Record<WorkState, string>;
  private readonly transitions: Record<string, string[]> | null;
  private readonly keyPrefix: string;
  private readonly initialState: string;
  private readonly pageSize: number;
  private readonly blocks: boolean;
  private nextId = 1;

  constructor(opts: FakeIssuesOptions = {}) {
    this.connectionId = opts.connectionId ?? 'conn-issues';
    this.clock = opts.clock ?? new FakeClock();
    this.capabilities = { ...DEFAULT_CAPS, ...opts.capabilities };
    this.actor = fakeActor(opts.actor, { id: 'ronin-app', login: 'ronin[bot]' });
    this.stateMap = { ...(this.capabilities.customStates ? CUSTOM_STATES : OPEN_CLOSED), ...opts.stateMap };
    this.transitions = this.capabilities.transitions ? (opts.transitions ?? this.defaultTransitions()) : null;
    this.keyPrefix = opts.keyPrefix ?? 'ENG';
    this.initialState = opts.initialState ?? this.stateMap.new;
    this.pageSize = opts.pageSize ?? 50;
    this.blocks = opts.blocks ?? true;
    this.world = new FakeIssuesWorld(this);
    if (this.capabilities.tasks !== 'none' || this.capabilities.subWorks) this.reflectTasks = (ref, tasks, o) => this.doReflectTasks(ref, tasks, o?.assignee);
    if (this.capabilities.proposals) this.proposals = (cursor) => this.doProposals(cursor);
    if (this.capabilities.planning) {
      Object.assign(this.plan, structuredClone(opts.planning ?? { projects: [], cycles: [], people: [] }));
      this.planning = async () => {
        this.failures.check('planning');
        return structuredClone({ projects: this.plan.projects, cycles: this.plan.cycles, people: this.plan.people });
      };
      this.currentCycle = async () => {
        this.failures.check('currentCycle');
        return currentCycleOf(this.plan, [...this.works.values()], this.keyPrefix);
      };
      this.plannedWorks = async (keys) => {
        this.failures.check('plannedWorks');
        return [...this.works.values()].filter((w) => keys.includes(w.key)).map((w) => plannedOf(this.plan, w));
      };
      this.createProject = async (project, key) => {
        this.failures.check('createProject');
        const had = this.plan.made.get(key);
        if (had) return { id: had.id, url: had.url };
        const id = `project-${this.plan.projects.length + 1}`;
        const lead = this.plan.people.find((p) => p.id === project.leadId)?.name;
        const made = { id, name: project.name, status: 'Backlog', statusType: 'backlog', description: project.description, ...(lead ? { lead } : {}) };
        this.plan.projects.push(made);
        this.plan.made.set(key, { ...made, content: project.content, url: `https://tracker.example.com/project/${id}` });
        return { id, url: `https://tracker.example.com/project/${id}` };
      };
      this.setCycle = async (ref, cycleId) => {
        this.failures.check('setCycle');
        const work = this.find(ref);
        if (work.planned.cycleId !== cycleId) this.touch(work, () => (work.planned.cycleId = cycleId));
      };
    }
    if (opts.images)
      this.uploadImage = async (image) => {
        this.failures.check('uploadImage');
        const url = `https://tracker.example.com/uploads/${this.images.size + 1}/${encodeURIComponent(image.name)}`;
        this.images.set(url, { name: image.name, contentType: image.contentType, size: image.data.byteLength });
        return url;
      };
  }

  async get(ref: ExternalRef): Promise<ExternalWork> {
    this.failures.check('get');

    return this.view(this.find(ref));
  }

  async create(work: NewWork, key: IdempotencyKey): Promise<ExternalWork> {
    this.failures.check('create');

    const made = [...this.works.values()].find((w) => w.createdWith === key);
    if (made) return this.view(made);

    return this.made(work, key, this.actor.identity);
  }

  // As `as` with personWrites; without it, or with null, as the connection.
  async createAs(work: NewWork, as: IdentityRef | null): Promise<ExternalWork> {
    this.failures.check('createAs');

    return this.made(work, null, this.writer(as));
  }

  async commentAs(ref: ExternalRef, body: string, as: IdentityRef | null): Promise<ExternalRef> {
    this.failures.check('commentAs');

    return this.world.addComment(this.find(ref), body, null, this.writer(as));
  }

  async editAs(ref: ExternalRef, edit: WorkEdit, _as: IdentityRef | null): Promise<void> {
    this.failures.check('editAs');

    const work = this.find(ref);
    const next = { title: edit.title ?? work.title, body: edit.body ?? work.body };
    if (next.title !== work.title || next.body !== work.body) this.touch(work, () => Object.assign(work, next));
  }

  // To the state done or discarded is mapped to; its block stays.
  async close(ref: ExternalRef, reason: ClosedReason, _as: IdentityRef | null): Promise<boolean> {
    this.failures.check('close');

    const work = this.find(ref);
    if (this.view(work).status === 'closed') return false;

    this.move(work, this.stateMap[reason === 'completed' ? 'done' : 'discarded'], work.blocked);

    return true;
  }

  private writer(as: IdentityRef | null): IdentityRef | null {
    return as && this.capabilities.personWrites ? as : this.actor.identity;
  }

  private made(work: NewWork, key: IdempotencyKey | null, by: IdentityRef | null): ExternalWork {
    const stored = this.store({ title: work.title, body: work.body, assignee: work.assignee ?? null });
    Object.assign(stored, {
      createdWith: key,
      createdBy: by,
      project: work.project.repo,
      planned: this.capabilities.planning
        ? { ...(work.projectId ? { projectId: work.projectId } : {}), ...(work.cycleId ? { cycleId: work.cycleId } : {}) }
        : {},
    });

    return this.view(stored);
  }

  // A project's: the ones created for it, and the rest (a person's) too.
  async openWorks(opts: { first?: number; project?: ProjectRef } = {}): Promise<ExternalWork[]> {
    this.failures.check('openWorks');

    return this.openViews(opts.project).slice(0, opts.first ?? this.pageSize);
  }

  // The closed ones, the last changed first, with what world.close said closed them.
  async closedWorks(opts: { first?: number; project?: ProjectRef } = {}): Promise<ClosedWork[]> {
    this.failures.check('closedWorks');

    return [...this.works.values()]
      .filter((w) => !opts.project || !w.project || w.project === opts.project.repo)
      .map((w) => ({ ...this.view(w), closedBy: w.closedBy, seq: w.seq }))
      .filter((w) => w.status === 'closed')
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || b.seq - a.seq)
      .slice(0, opts.first ?? this.pageSize)
      .map(({ seq: _seq, ...w }) => w);
  }

  // The fake numbers its works across projects, as its ids.
  workRef(_project: ProjectRef, number: number): ExternalRef {
    return { connectionId: this.connectionId, kind: 'work', id: String(number) };
  }

  async assigned(opts: { first?: number; project?: ProjectRef } = {}): Promise<ExternalWork[]> {
    this.failures.check('assigned');

    const me = this.actor.identity?.id;
    if (!me) return [];

    return this.openViews(opts.project)
      .filter((w) => w.assignee?.id === me)
      .slice(0, opts.first ?? this.pageSize);
  }

  // Finds by its key, or by words of its title or description.
  async search(query: string, opts: { first?: number; project?: ProjectRef } = {}): Promise<ExternalWork[]> {
    this.failures.check('search');

    const q = query.trim().toLowerCase();
    if (!q) return [];

    return [...this.works.values()]
      .filter((w) => !opts.project || !w.project || w.project === opts.project.repo)
      .filter((w) => w.key.toLowerCase() === q || `${w.title}\n${w.body}`.toLowerCase().includes(q))
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || b.seq - a.seq)
      .slice(0, opts.first ?? this.pageSize)
      .map((w) => this.view(w));
  }

  async updateBody(ref: ExternalRef, body: string): Promise<void> {
    this.failures.check('updateBody');

    const work = this.find(ref);
    if (work.body === body) return;

    this.touch(work, () => (work.body = body));
  }

  async changedSince(cursor: Cursor | null): Promise<Page<ExternalWork>> {
    this.failures.check('changedSince');

    const items = [...this.works.values()].map((w) => ({ seq: w.seq, value: () => this.view(w) }));

    return this.log.page(items, cursor, this.pageSize);
  }

  async reflectState(ref: ExternalRef, { state, blocked }: WorkReflection): Promise<void> {
    this.failures.check('reflectState');

    const work = this.find(ref);
    // A closed one stays closed: an open state doesn't reopen it.
    const stays = this.view(work).status === 'closed' && !isClosingState(state);

    this.move(work, stays ? work.stateName : this.stateMap[state], blocked);
  }

  private move(work: StoredWork, target: string, shown: boolean): void {
    const blocked = this.blocks && shown;
    const moves = work.stateName !== target;
    if (!moves && work.blocked === blocked) return;

    if (moves && this.transitions && !(this.transitions[work.stateName] ?? []).includes(target)) {
      throw new IntegrationError('no_transition', `no hay transición de «${work.stateName}» a «${target}» en ${work.key}`);
    }

    this.touch(work, () => Object.assign(work, { stateName: target, blocked }));
  }

  async comments(ref: ExternalRef, opts: { last?: number } = {}): Promise<WorkComment[]> {
    this.failures.check('comments');

    const all = this.find(ref).comments.map((c) => ({ ref: c.ref, author: c.author ? (c.author.login ?? c.author.id) : null, body: c.body, createdAt: c.at }));
    return opts.last !== undefined ? all.slice(-opts.last) : all;
  }

  // In memory, looking for the key costs nothing: it always looks.
  async comment(ref: ExternalRef, body: string, key: IdempotencyKey, _attempt?: WriteAttempt): Promise<ExternalRef> {
    this.failures.check('comment');

    const work = this.find(ref);
    const existing = work.comments.find((c) => c.key === key);
    if (existing) return existing.ref;

    return this.world.addComment(work, body, key, this.actor.identity);
  }

  // As Linear's: by its key.
  async changeReference(ref: ExternalRef, { closes }: { closes: boolean; project: ProjectRef }): Promise<string> {
    this.failures.check('changeReference');

    return `${closes ? 'Fixes' : 'Part of'} ${this.find(ref).key}`;
  }

  async assign(ref: ExternalRef, who: IdentityRef | null): Promise<void> {
    this.failures.check('assign');

    const work = this.find(ref);
    if ((work.assignee?.id ?? null) === (who?.id ?? null)) return;

    this.touch(work, () => (work.assignee = who));
  }

  private async doReflectTasks(ref: ExternalRef, tasks: TaskView[], assignee?: IdentityRef): Promise<SubWorkRef[] | void> {
    this.failures.check('reflectTasks');

    const work = this.find(ref);
    if (this.capabilities.subWorks && hasSubWorks(tasks)) return reflectSubWorks(this, work, tasks, assignee);
    const next = tasks.map((t) => ({ ...t })).sort((a, b) => a.position - b.position);
    if (JSON.stringify(next) === JSON.stringify(work.tasks)) return;

    this.touch(work, () => (work.tasks = next));
  }

  private async doProposals(cursor: Cursor | null): Promise<Page<Proposal>> {
    this.failures.check('proposals');

    const items = this.proposalList.map((p) => ({ seq: p.seq, value: (): Proposal => ({ ref: p.ref, proposedBy: p.proposedBy, at: p.at }) }));

    return this.log.page(items, cursor, this.pageSize);
  }

  // What the world side needs from the inside.
  /** @internal */ find(ref: ExternalRef): StoredWork {
    const work = ref.connectionId === this.connectionId && ref.kind === 'work' ? this.works.get(ref.id) : undefined;
    if (!work) throw notFound('el issue', ref.id);

    return work;
  }

  /** @internal */ now(): Date {
    return this.clock.now();
  }

  /** @internal */ touch(work: StoredWork, change: () => void): void {
    change();
    work.seq = this.log.bump();
    work.updatedAt = this.clock.now();
  }

  /** @internal */ store(input: { title: string; body?: string; assignee?: IdentityRef | null; stateName?: string }): StoredWork {
    const id = String(this.nextId++);
    const work: StoredWork = {
      id,
      key: `${this.keyPrefix}-${id}`,
      title: input.title,
      body: input.body ?? '',
      planned: {},
      createdWith: null,
      createdBy: null,
      project: null,
      stateName: input.stateName ?? this.initialState,
      blocked: false,
      assignee: input.assignee ?? null,
      comments: [],
      tasks: [],
      parent: null,
      closedBy: null,
      createdAt: this.clock.now(),
      updatedAt: this.clock.now(),
      seq: this.log.bump(),
    };
    this.works.set(id, work);

    return work;
  }

  /** @internal */ propose(ref: ExternalRef, by: IdentityRef | null): void {
    this.find(ref);
    this.proposalList.push({ ref, proposedBy: by, at: this.clock.now(), seq: this.log.bump() });
  }

  /** @internal */ childrenOf(parent: StoredWork): StoredWork[] {
    return [...this.works.values()].filter((w) => w.parent === parent.id);
  }

  /** @internal */ refOf(work: StoredWork): ExternalRef {
    return { connectionId: this.connectionId, kind: 'work', id: work.id, url: this.urlOf(work) };
  }

  /** @internal */ closedStateFor(reason: 'completed' | 'not_planned'): string {
    return reason === 'completed' ? this.stateMap.done : this.stateMap.discarded;
  }

  /** @internal */ urlOf(work: StoredWork): string {
    return `https://tracker.example.com/${work.key}`;
  }

  /** @internal */ nextCommentId(): string {
    return String(this.nextId++);
  }

  // The open ones of `project` (all of them without it), the last changed first.
  private openViews(project?: ProjectRef): ExternalWork[] {
    return [...this.works.values()]
      .map((w) => ({ w, view: this.view(w) }))
      .filter(({ w, view }) => view.status === 'open' && (!project || !w.project || w.project === project.repo))
      .sort((a, b) => b.w.updatedAt.getTime() - a.w.updatedAt.getTime() || b.w.seq - a.w.seq)
      .map(({ view }) => view);
  }

  /** @internal */ viewOf(work: StoredWork): ExternalWork {
    return this.view(work);
  }

  private view(work: StoredWork): ExternalWork {
    const closedReason = work.stateName === this.stateMap.done ? 'completed' : work.stateName === this.stateMap.discarded ? 'not_planned' : null;

    return {
      ref: this.refOf(work),
      key: work.key,
      title: work.title,
      body: work.body,
      status: closedReason ? 'closed' : 'open',
      stateName: work.stateName,
      closedReason,
      assignee: work.assignee,
      author: work.createdBy,
      createdAt: work.createdAt,
      ...(this.blocks ? { blocked: work.blocked } : {}),
      url: this.urlOf(work),
      updatedAt: work.updatedAt,
    };
  }

  private defaultTransitions(): Record<string, string[]> {
    const all = [...new Set(Object.values(this.stateMap))];
    const closed = new Set([this.stateMap.done, this.stateMap.discarded]);

    return Object.fromEntries(all.map((s) => [s, closed.has(s) ? [] : all.filter((t) => t !== s)]));
  }
}
