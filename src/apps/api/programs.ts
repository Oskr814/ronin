import { agentsInUse } from '@domains/workspaces/programs.js';
import { keepPrograms, type Keeper } from '@platform/agents/program/programs.js';
import { getDb, type Db } from '@platform/db/db.js';
import { notifyChange } from '@platform/events/changes.js';
import { enqueue } from './jobs/store.js';

// The agents' programs, kept installed (#1381): by the API and by the
// runner, whichever starts first after an update; one of them installs.

// What waited for it goes on now, not on the next tick.
export async function programInstalled(): Promise<void> {
  notifyChange({ type: 'workspaces' });
  await enqueue(getDb(), 'tick', { dedupeKey: 'tick' });
}

export const startPrograms = (db: Db): Keeper => keepPrograms(() => agentsInUse(db), programInstalled);
