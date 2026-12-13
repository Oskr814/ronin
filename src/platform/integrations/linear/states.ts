import type { WorkState } from '@platform/db/schema.js';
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
