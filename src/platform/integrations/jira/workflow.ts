import type { WorkState } from '@platform/db/schema.js';
import { IntegrationError } from '../contract/errors.js';
import type { WorkType } from '../contract/issues.js';
import { mappedMove, type StateMap, type TrackerStatus, type TrackerStatuses } from '../contract/states.js';
import { Fresh } from '../contract/fresh.js';
import type { JiraClient } from './client.js';
import { fits, isCanceled, isReview, nextTransition, transitionFor } from './states.js';
import type { JiraIssueNode, JiraStatus, JiraTransition } from './types.js';

// A JIRA project's issue types and workflow, and the connection's settings
// on them (#1022): the type a work is created as, and the statuses ronin's
// states go to. Without a mapping of the states, states.ts decides by the
// status's category and name.

// The connection's settings (connections.config.issues).
export interface JiraSettings {
  // The issue type's id a work without one is created as.
  defaultType?: string;
  // Ajustes' mapping of ronin's states to the project's statuses, by id.
  states?: StateMap;
}

// Where a work ended up: its status, and whether that one says it's
// discarded on its own (if not, a discarded work carries the label).
export interface Moved {
  status: JiraStatus;
  discarded: boolean;
}

// How long the settings and the project's types and statuses are kept before reading them again.
const SETTINGS_TTL_MS = 30_000;
const PROJECT_TTL_MS = 10 * 60_000;

export class JiraWorkflow {
  private readonly settingsRead = new Fresh<JiraSettings>(SETTINGS_TTL_MS);
  private readonly typesRead = new Fresh<IssueType[]>(PROJECT_TTL_MS);
  private readonly statusesRead = new Fresh<TypeStatuses[]>(PROJECT_TTL_MS);
  // The mapping as last read, for what has to say it without waiting (toWork).
  private lastMap: StateMap | null = null;

  constructor(
    private readonly client: JiraClient,
    private readonly project: string,
    private readonly readSettings: () => Promise<JiraSettings>,
  ) {}

  async settings(): Promise<JiraSettings> {
    const settings = await this.settingsRead.get(this.readSettings);
    this.lastMap = settings.states ?? null;

    return settings;
  }

  // Whether a closed issue's status says it wasn't done: one of discarded's
  // row, or without a mapping, a canceled one.
  isDiscarded(status: JiraStatus): boolean {
    return this.lastMap ? (this.lastMap.discarded ?? []).includes(status.id) : isCanceled(status);
  }

  // The project's standard types, without epics or subtasks. The default
  // is the connection's, if the project still has it; else a task, if it
  // has one, or its first.
  async workTypes(): Promise<WorkType[]> {
    const [types, settings] = await Promise.all([this.issueTypes(), this.settings()]);
    const chosen = types.find((t) => t.id === settings.defaultType) ?? types.find((t) => /^(task|tarea)$/i.test(t.name)) ?? types[0];

    return types.map((t) => ({ id: t.id, name: t.name, default: t === chosen }));
  }

  async typeFor(type: string | undefined): Promise<string> {
    const types = await this.workTypes();
    if (type) {
      if (!types.some((t) => t.id === type)) throw new IntegrationError('invalid', `JIRA: el proyecto ${this.project} ya no tiene ese tipo de incidencia`);

      return type;
    }

    const chosen = types.find((t) => t.default);
    if (!chosen) throw new IntegrationError('invalid', `JIRA: el proyecto ${this.project} no tiene un tipo de incidencia en el que crear`);

    return chosen.id;
  }

  // The statuses of the standard types' workflows, in JIRA's order, with
  // the types that have each; and the mapping that does what states.ts does.
  async statuses(): Promise<TrackerStatuses> {
    const [types, byType] = await Promise.all([this.issueTypes(), this.statusesRead.get(() => this.readStatuses())]);
    const standard = new Map(types.map((t) => [t.id, t.name]));
    const all = new Map<string, TrackerStatus & { status: JiraStatus }>();
    for (const type of byType) {
      const name = standard.get(type.id);
      if (!name) continue;

      for (const s of type.statuses) {
        const seen = all.get(s.id) ?? { id: s.id, name: s.name, category: s.statusCategory.key, types: [], status: s };
        seen.types!.push(name);
        all.set(s.id, seen);
      }
    }

    const statuses = [...all.values()];
    const ids = (pick: (s: JiraStatus) => boolean) => statuses.filter((s) => pick(s.status)).map((s) => s.id);
    const category = (key: JiraStatus['statusCategory']['key']) => (s: JiraStatus) => s.statusCategory.key === key;

    return {
      statuses: statuses.map(({ status: _status, ...s }) => s),
      suggested: {
        new: ids(category('new')),
        ready: ids(category('new')),
        in_progress: ids((s) => category('indeterminate')(s) && !isReview(s)),
        in_review: ids(isReview),
        done: ids((s) => category('done')(s) && !isCanceled(s)),
        discarded: ids(isCanceled),
      },
    };
  }

  // Moves it to `state` through a transition, unless it's already there.
  async moveTo(node: JiraIssueNode, state: WorkState): Promise<Moved> {
    const map = (await this.settings()).states;
    if (!map) return this.guessedMove(node, state);

    const status = node.fields.status;
    let transitions: JiraTransition[] = [];
    const mapped = await mappedMove(map, state, status.id, async () => {
      transitions = await this.transitionsOf(node);
      return new Set(transitions.map((t) => t.to.id));
    });
    if (!mapped) throw this.noTransition(node, state);
    if (mapped.stays) return { status, discarded: mapped.row === 'discarded' };

    const transition = transitions.find((t) => t.to.id === mapped.to)!;
    await this.transition(node, transition);

    return { status: transition.to, discarded: mapped.row === 'discarded' };
  }

  // A linked pull request merged (#945): to done's status with a mapping,
  // one step forward without one. null if it doesn't move: it's closed
  // already, or the workflow doesn't reach it.
  async advance(node: JiraIssueNode): Promise<string | null> {
    const status = node.fields.status;
    if (status.statusCategory.key === 'done') return null;

    if ((await this.settings()).states) {
      const moved = await this.moveTo(node, 'done').catch((error: unknown) => {
        if (error instanceof IntegrationError && error.code === 'no_transition') return null;
        throw error;
      });

      return moved && moved.status.id !== status.id ? moved.status.name : null;
    }

    const next = nextTransition(status, await this.transitionsOf(node));
    if (!next) return null;

    await this.transition(node, next);

    return next.to.name;
  }

  // Without a mapping: by the status's category and name (states.ts).
  private async guessedMove(node: JiraIssueNode, state: WorkState): Promise<Moved> {
    const status = node.fields.status;
    if (fits(state, status)) return { status, discarded: isCanceled(status) };

    const transitions = await this.transitionsOf(node);
    if (
      state === 'in_review' &&
      fits(
        state,
        status,
        transitions.some((t) => isReview(t.to)),
      )
    )
      return { status, discarded: false };

    const transition = transitionFor(state, transitions);
    if (!transition) throw this.noTransition(node, state);

    await this.transition(node, transition);

    return { status: transition.to, discarded: isCanceled(transition.to) };
  }

  private noTransition(node: JiraIssueNode, state: WorkState): IntegrationError {
    return new IntegrationError('no_transition', `JIRA: ${node.key} no tiene cómo pasar de «${node.fields.status.name}» a ${state}`);
  }

  private async transitionsOf(node: JiraIssueNode): Promise<JiraTransition[]> {
    const { transitions } = await this.client.request<{ transitions: JiraTransition[] }>('GET', `/rest/api/3/issue/${node.id}/transitions`);

    return transitions;
  }

  private async transition(node: JiraIssueNode, transition: JiraTransition): Promise<void> {
    await this.client.request('POST', `/rest/api/3/issue/${node.id}/transitions`, { transition: { id: transition.id } });
  }

  // The project's epic type, the level above the standard ones (#1002): what
  // the slices of a work are grouped in. null if the project has none.
  async epicType(): Promise<string | null> {
    return (await this.allTypes()).find((t) => !t.subtask && t.hierarchyLevel === 1)?.id ?? null;
  }

  private async issueTypes(): Promise<IssueType[]> {
    return (await this.allTypes()).filter((t) => !t.subtask && (t.hierarchyLevel ?? 0) === 0);
  }

  private allTypes(): Promise<IssueType[]> {
    return this.typesRead.get(() =>
      this.client
        .request<{ issueTypes?: IssueType[]; values?: IssueType[] }>('GET', `/rest/api/3/issue/createmeta/${encodeURIComponent(this.project)}/issuetypes`)
        .then((data) => data.issueTypes ?? data.values ?? []),
    );
  }

  private readStatuses(): Promise<TypeStatuses[]> {
    return this.client.request<TypeStatuses[]>('GET', `/rest/api/3/project/${encodeURIComponent(this.project)}/statuses`);
  }
}

interface IssueType {
  id: string;
  name: string;
  subtask?: boolean;
  hierarchyLevel?: number;
}

// GET /project/{key}/statuses: each issue type with its workflow's statuses.
interface TypeStatuses {
  id: string;
  name: string;
  statuses: JiraStatus[];
}
