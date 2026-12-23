import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';

// How many calls go to each integration, by hour (#1293): what tells whether
// the periodic queries spend more than reading everything did. Each process
// counts its own and adds them to the base every now and then.

const FLUSH_MS = 30_000;
const HOUR_MS = 60 * 60_000;

const pending = new Map<string, { calls: number; unchanged: number }>();
const hourOf = (at: number) => new Date(Math.floor(at / HOUR_MS) * HOUR_MS).toISOString();

// `unchanged`: a 304, which GitHub doesn't count against the limit.
export function countCall(integration: string, unchanged = false, now = Date.now()): void {
  const key = `${hourOf(now)} ${integration}`;
  const had = pending.get(key) ?? { calls: 0, unchanged: 0 };
  pending.set(key, { calls: had.calls + 1, unchanged: had.unchanged + (unchanged ? 1 : 0) });
}

export async function flushCalls(db: Db): Promise<void> {
  const taken = [...pending];
  pending.clear();
  for (const [key, { calls, unchanged }] of taken) {
    const [hour, integration] = key.split(' ');
    await db
      .insertInto('integration_calls')
      .values({ hour, integration, calls, unchanged })
      .onConflict((oc) =>
        oc.columns(['hour', 'integration']).doUpdateSet({
          calls: sql`integration_calls.calls + excluded.calls`,
          unchanged: sql`integration_calls.unchanged + excluded.unchanged`,
        }),
      )
      .execute();
  }
}

export interface HourCalls {
  integration: string;
  calls: number;
  unchanged: number;
}

// The calls of the hour `at` is in.
export function callsOf(db: Db, at: number): Promise<HourCalls[]> {
  return db
    .selectFrom('integration_calls')
    .select(['integration', 'calls', 'unchanged'])
    .where('hour', '=', new Date(hourOf(at)))
    .orderBy('integration')
    .execute();
}

// A failure to count never stops anything. Returns how to stop.
export function startCallCounter(db: Db): () => Promise<void> {
  const flush = () => flushCalls(db).catch((error: unknown) => log.error('integraciones: no se pudieron contar las consultas', error));
  const timer = setInterval(() => void flush(), FLUSH_MS);
  timer.unref();

  return async () => {
    clearInterval(timer);
    await flush();
  };
}
