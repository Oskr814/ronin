import { decide } from './decide.js';
import type { Action, ReadWork, PlannerDeps } from './types.js';
import type { WorkTarget } from '@domains/model/types.js';
import { readSnapshot } from './snapshot.js';

// The planner over one work (#501, S3 step 3): read its snapshot and
// decide. It carries out nothing (the executor does, PR 4b).

export interface Planned extends ReadWork {
  actions: Action[];
}

export async function planWork(deps: PlannerDeps, work: WorkTarget): Promise<Planned | null> {
  const read = await readSnapshot(deps, work);
  if (!read) return null;

  return { ...read, actions: decide(read.snapshot, deps.limits) };
}
