import { decide } from './decide.js';
import type { Action, Failure, Limits, ReadWork, SnapshotDeps, PlannerDeps } from './types.js';
import type { WorkTarget } from '@domains/model/types.js';
import { readSnapshot } from './snapshot.js';

// The planner over one work (#501, S3 step 3): read its snapshot, decide,
// and when deciding needs why a change's checks fail, read that too and
// decide again. It carries out nothing (the executor does, PR 4b).

export interface Planned extends ReadWork {
  actions: Action[];
}

export async function planWork(deps: PlannerDeps, work: WorkTarget): Promise<Planned | null> {
  const read = await readSnapshot(deps, work);
  if (!read) return null;

  const actions = decide(read.snapshot, deps.limits);
  const need = actions.find((a) => a.kind === 'read_failure');
  if (!need) return { ...read, actions };

  const failure = await deps.failure(read.numbers.get(need.change)!);
  const snapshot = { ...read.snapshot, changes: read.snapshot.changes.map((c) => (c.key === need.change ? { ...c, failure } : c)) };

  return { ...read, snapshot, actions: decide(snapshot, deps.limits) };
}
