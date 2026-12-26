import { sql } from 'kysely';
import { setTimeout as sleep } from 'node:timers/promises';
import { config } from '@platform/config/config.js';
import { getDb } from '@platform/db/db.js';
import { release, tryTake } from '@platform/locks/locks-db.js';
import { log } from '@platform/logger.js';

// The budget of apps up at once in the installation (#898, part 4):
// config.appsMaxUp, for every kind of app ronin brings up. Previews come
// first: one never waits, it pauses the oldest preview in its way
// (domains/previews/preview/room.ts). A prototype, a reproduction or an
// exploration waits its turn here until the previews and the others up
// leave room for it, and holds it until its app is down.
//
// Each turn held is a lock row (scope `apps`, name app-<i>) with the lease
// its process renews (platform/locks/locks-db.ts): one whose process died
// frees itself. Counting and taking go under one more (`turn`), so two that
// wait never take the last one together.

const SCOPE = 'apps';
const TURN = 'turn';

export interface AppTurn {
  release(): Promise<void>;
}

interface TurnOptions {
  intervalMs?: number;
  timeoutMs?: number;
  // Runs once, when there's no room and it starts waiting.
  onWait?: () => void | Promise<void>;
  // Aborted, it stops waiting: null, as without room.
  signal?: AbortSignal;
}

// The previews up, from their table (domains/previews), and the turns held.
export async function appsUp(): Promise<{ previews: number; others: number }> {
  const db = getDb();
  const previews = await db
    .selectFrom('pr_previews')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where('status', '=', 'up')
    .executeTakeFirstOrThrow();
  const others = await db
    .selectFrom('locks')
    .select((eb) => eb.fn.countAll<string>().as('n'))
    .where('scope', '=', SCOPE)
    .where('name', 'like', 'app-%')
    .where('lease_until', '>', sql<Date>`now()`)
    .executeTakeFirstOrThrow();

  return { previews: Number(previews.n), others: Number(others.n) };
}

// One turn, if the budget has room for it now.
async function tryTurn(): Promise<AppTurn | null> {
  const db = getDb();
  if (!(await tryTake(db, SCOPE, TURN))) return null;

  try {
    const up = await appsUp();
    if (up.previews + up.others >= config.appsMaxUp) return null;

    // Past the budget's numbers there's always a free one: appsUp counted fewer.
    for (let i = 0; i < config.appsMaxUp + up.others; i++) {
      const name = `app-${i}`;
      if (await tryTake(db, SCOPE, name)) return { release: () => release(db, SCOPE, name) };
    }
    return null;
  } finally {
    await release(db, SCOPE, TURN);
  }
}

// Waits for room in the budget, for the app `label` names (in the log).
// Null if the time ran out (3 hours by default) without it.
export async function takeAppTurn(label: string, opts: TurnOptions = {}): Promise<AppTurn | null> {
  const intervalMs = opts.intervalMs ?? 30_000;
  const deadline = Date.now() + (opts.timeoutMs ?? 3 * 60 * 60_000);

  for (let waited = false; ; waited = true) {
    const turn = await tryTurn();
    if (turn) {
      if (waited) log.info(`${label}: le tocó su turno para levantar la aplicación`);
      return turn;
    }
    if (Date.now() >= deadline || opts.signal?.aborted) return null;

    if (!waited) {
      log.info(`${label}: espera su turno, ya hay ${config.appsMaxUp} aplicaciones arriba`);
      await opts.onWait?.();
    }
    await sleep(intervalMs, undefined, opts.signal ? { signal: opts.signal } : {}).catch(() => {});
  }
}

// Runs fn holding a turn; throws if none came in time.
export async function withAppTurn<T>(label: string, fn: () => Promise<T>, opts: TurnOptions = {}): Promise<T> {
  const turn = await takeAppTurn(label, opts);
  if (!turn) throw new Error(`no hubo lugar para levantar la aplicación: ya había ${config.appsMaxUp} arriba durante horas`);

  try {
    return await fn();
  } finally {
    await turn.release();
  }
}
