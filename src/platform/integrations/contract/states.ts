import type { WorkState } from '@platform/db/schema.js';

// Which of the tracker's statuses shows each of ronin's states (#1022): an
// admin's mapping per connection, in Ajustes. Each state has a row of the
// tracker's statuses, its destination first; a status can be in several
// rows. A connection without one moves the state as each integration
// decides on its own (by the status's category and name).
//
// Moving a work to a state:
//   - already in one of the row's statuses: it stays;
//   - if not, to the first of the row its workflow reaches, the destination
//     first (Linear reaches any; JIRA, the transitions from where it is);
//   - in review without one: as in progress; discarded without one: as done,
//     and the integration marks it discarded (a label);
//   - new with an empty row: it stays wherever it is;
//   - none of that: no_transition, and the work blocks.

export const WORK_STATES: readonly WorkState[] = ['new', 'ready', 'in_progress', 'in_review', 'done', 'discarded'];

export type StateMap = Partial<Record<WorkState, string[]>>;

// A status of the tracker, as Ajustes shows it to map: its category says
// where it is in the flow, and `types` which issue types' workflow has it
// (JIRA's; absent, every work can be in it).
export interface TrackerStatus {
  id: string;
  name: string;
  category: 'new' | 'indeterminate' | 'done';
  types?: string[];
}

export interface TrackerStatuses {
  statuses: TrackerStatus[];
  // The mapping that does what the integration does on its own: the one
  // Ajustes starts from, and Restablecer goes back to.
  suggested: StateMap;
}

// Where a state falls back to when its row has nothing the work reaches.
const FALLBACK: Partial<Record<WorkState, WorkState>> = { in_review: 'in_progress', discarded: 'done' };

// Where the work goes: it stays, or moves to `to`. `row` is the state whose
// row decided it (discarded's fallback is done's). null: nowhere, no_transition.
export type Mapped = { stays: true; row: WorkState } | { stays: false; to: string; row: WorkState } | null;

// `reachable` is read only if the work isn't already in the state's own row.
export async function mappedMove(
  map: StateMap,
  state: WorkState,
  current: string,
  reachable: () => Promise<ReadonlySet<string>> | ReadonlySet<string>,
): Promise<Mapped> {
  let can: ReadonlySet<string> | null = null;

  for (let row: WorkState | undefined = state; row; row = FALLBACK[row]) {
    const ids = map[row] ?? [];
    if (!ids.length) continue;
    if (ids.includes(current)) return { stays: true, row };

    can ??= await reachable();
    const to = ids.find((id) => can!.has(id));
    if (to) return { stays: false, to, row };
  }

  return state === 'new' && !map.new?.length ? { stays: true, row: 'new' } : null;
}

// The mapping saved in a connection's config, or null when it has none or
// it isn't one: each state's row of status ids, without repeats.
export function stateMapOf(raw: unknown): StateMap | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const map: StateMap = {};
  for (const state of WORK_STATES) {
    const ids = (raw as Record<string, unknown>)[state];
    if (!Array.isArray(ids)) continue;

    map[state] = [...new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0))];
  }

  return map;
}
