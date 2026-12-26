import { AsyncLocalStorage } from 'node:async_hooks';

// The turn of a request the worker is at (turn.ts), for what writes on the
// request to know whether it still counts (requests.ts), without passing it
// through everything in between.

export interface Turn {
  request: number;
  // The request's `turn` when it began: another one now, and it's out of date.
  turn: number;
  over: AbortController;
  // The agent's run going on, for who stops it.
  run?: string;
  onStep: (line: string) => void;
}

const current = new AsyncLocalStorage<Turn>();

export const withTurn = <T>(turn: Turn, fn: () => Promise<T>): Promise<T> => current.run(turn, fn);

export const currentTurn = (): Turn | undefined => current.getStore();

// The person stopped it or wrote again: what it was at is left as it is, without a word.
export const superseded = (): boolean => currentTurn()?.over.signal.aborted ?? false;

// Whether what the turn brings still goes on the request.
export function stillCounts(r: { number: number; turn?: number }): boolean {
  const turn = currentTurn();
  if (!turn || turn.request !== r.number) return true;
  if ((r.turn ?? 0) !== turn.turn) turn.over.abort();

  return !turn.over.signal.aborted;
}
