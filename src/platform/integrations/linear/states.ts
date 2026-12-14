import type { WorkState } from '@platform/db/schema.js';
import { IntegrationError } from '../contract/errors.js';
import { mappedMove, type StateMap, type TrackerStatuses } from '../contract/states.js';
import type { LinearState, LinearStateType } from './queries.js';

// Which of a Linear team's states shows each of ronin's, by the state's
// type (issues.ts says how): a team names its states as it likes, but each
// has one of Linear's types.

export const isReview = (s: { name: string }) => /review|revisi/i.test(s.name);

// The team's state for ronin's, or null to leave it as it is.
export function stateFor(state: WorkState, current: { id: string; type: LinearStateType; name: string }, states: LinearState[]): LinearState | null {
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

// The mapping that does what stateFor does (#1022): what Ajustes starts from.
export function suggestedStates(states: LinearState[]): StateMap {
  const ids = (pick: (s: LinearState) => boolean) => states.filter(pick).map((s) => s.id);

  return {
    new: ids((s) => ['triage', 'backlog', 'unstarted'].includes(s.type)),
    ready: ids((s) => s.type === 'unstarted'),
    in_progress: ids((s) => s.type === 'started' && !isReview(s)),
    in_review: ids((s) => s.type === 'started' && isReview(s)),
    done: ids((s) => s.type === 'completed'),
    discarded: ids((s) => s.type === 'canceled' || s.type === 'duplicate'),
  };
}

// The team's states as Ajustes maps them (#1022).
export function statusesOf(states: LinearState[]): TrackerStatuses {
  const category = (t: LinearStateType) => (t === 'started' ? 'indeterminate' : ['completed', 'canceled', 'duplicate'].includes(t) ? 'done' : 'new');

  return { statuses: states.map((s) => ({ id: s.id, name: s.name, category: category(s.type) })), suggested: suggestedStates(states) };
}

// By Ajustes' mapping (contract/states.ts), where there's one: the state
// to go to, or undefined if it stays; no_transition if the mapping has
// nowhere. Without one, stateFor.
export async function mappedState(
  map: StateMap | undefined,
  state: WorkState,
  current: { id: string; type: LinearStateType; name: string },
  states: LinearState[],
): Promise<LinearState | null | undefined> {
  if (!map) return stateFor(state, current, states);

  const mapped = await mappedMove(map, state, current.id, () => new Set(states.map((s) => s.id)));
  if (!mapped) throw new IntegrationError('no_transition', `Linear: ningún estado del equipo es ${state} en Ajustes`);

  return mapped.stays ? undefined : (states.find((s) => s.id === mapped.to) ?? null);
}
