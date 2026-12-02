import { sql, type Transaction } from 'kysely';
import { requireDb, type Db } from '../db/db.js';
import type { Database } from '../db/schema.js';
import { timed } from '../timing.js';

// Every store keeps its data in Postgres (#235, stage 2; only there since
// #831).

export type Trx = Transaction<Database>;

// One operation on the store, timed as Server-Timing's db (#235, stage 1).
export function onStore<T>(op: (db: Db) => Promise<T>): Promise<T> {
  const db = requireDb();

  return timed('db', () => op(db));
}

export { requireDb };

// Postgres's advisory locks, one key per store: changes that read and write
// more than one row (a new number, a whole list) take turns on theirs, as
// the file's lock made them. Each key in one place, so no two stores share
// one by accident.
export const STORE_LOCKS = {
  meetings: 62_001,
  portalAccounts: 114_001,
  portalRequests: 114_002,
  settings: 174_001,
} as const;

export type StoreLock = keyof typeof STORE_LOCKS;

// Waits its turn on the store's key until the transaction ends.
export async function takeTurn(trx: Trx, lock: StoreLock): Promise<void> {
  await sql`select pg_advisory_xact_lock(${STORE_LOCKS[lock]})`.execute(trx);
}
