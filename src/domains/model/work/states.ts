import type { ChangeState, TaskState, WorkState } from '@platform/db/schema.js';

// The state machines of the own model (#501, docs/INTEGRATIONS.md §3): which
// moves the core may make. Blocked isn't a state (a block is a row in
// `blocks`), so none of these says it. The import doesn't go through them:
// it copies what the labels say, whatever that is.
//
//   new ──► ready ──► in_progress ──► in_review ──► done
//             (from any but the last two) ──► discarded
//   done, discarded ──► ready, in_progress: a person takes it up again
//                 (resume.ts, #1423); nothing else does.
//   new ──► done: the team did it without ronin, and closed it in the
//                 tracker (a portal request of theirs, #838).

const WORK_MOVES: Record<WorkState, readonly WorkState[]> = {
  // Straight to in_progress: a fix that needs no plan (one slice).
  new: ['ready', 'in_progress', 'done', 'discarded'],
  ready: ['in_progress', 'discarded'],
  // Straight to done: the last task merged while another was still being worked.
  in_progress: ['in_review', 'done', 'discarded'],
  // Back to in_progress: a review asks for changes, or the next task starts.
  in_review: ['in_progress', 'done', 'discarded'],
  done: ['ready', 'in_progress'],
  discarded: ['ready', 'in_progress'],
};

// pending → in_progress → in_review → merged | discarded. A run that gave up
// puts its task back to pending; a PR opened by hand skips in_progress.
const TASK_MOVES: Record<TaskState, readonly TaskState[]> = {
  pending: ['in_progress', 'in_review', 'discarded'],
  in_progress: ['pending', 'in_review', 'discarded'],
  in_review: ['in_progress', 'merged', 'discarded'],
  merged: [],
  discarded: [],
};

// A closed PR can be reopened; a merged one is final.
const CHANGE_MOVES: Record<ChangeState, readonly ChangeState[]> = {
  open: ['merged', 'closed'],
  closed: ['open'],
  merged: [],
};

export type ModelThing = 'work' | 'task' | 'change';

export class InvalidMoveError extends Error {
  constructor(
    readonly thing: ModelThing,
    readonly from: string,
    readonly to: string,
  ) {
    super(`${thing === 'work' ? 'un trabajo' : thing === 'task' ? 'una tarea' : 'un cambio'} no pasa de ${from} a ${to}`);
    this.name = 'InvalidMoveError';
  }
}

export function canMoveWork(from: WorkState, to: WorkState): boolean {
  return WORK_MOVES[from].includes(to);
}

export function canMoveTask(from: TaskState, to: TaskState): boolean {
  return TASK_MOVES[from].includes(to);
}

export function canMoveChange(from: ChangeState, to: ChangeState): boolean {
  return CHANGE_MOVES[from].includes(to);
}

// Done and discarded close a work: closed_at is set when it gets there.
export function isClosedWork(state: WorkState): boolean {
  return state === 'done' || state === 'discarded';
}
