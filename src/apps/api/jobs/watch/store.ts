import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';

// What the periodic queries keep in the base (#1293, 0115): the API's
// process says what's open, and the runner's, which may be another, reads it.

// An open page asks for itself every 30 s: past this, it was closed.
const VIEWING_MS = 75_000;
const SAID_EVERY_MS = 10_000;
// An item opened in this long is one someone works with: what changes in it
// is asked for in the background too, with nobody looking.
export const WORKING_MS = 12 * 60 * 60_000;
// The latest ones, so a day of opening many doesn't grow the queries.
const MOST_WORKING = 40;

const said = new Map<string, number>();

// The page of a work in Linear or JIRA, open (#1293): its comments are asked
// for while it is, because one doesn't always move the issue's date there.
// None of the parts has a space: the connection's id, the issue's id there,
// the repository and the dashboard's id (`<workspace>/ENG-12`).
export interface OpenWork {
  connectionId: string;
  externalId: string;
  repo: string;
  item: string;
}

const OPEN_WORK = 'work:';

export const openWorkKey = ({ connectionId, externalId, repo, item }: OpenWork): string => `${OPEN_WORK}${connectionId} ${externalId} ${repo} ${item}`;

export function openWorkOf(key: string): OpenWork | null {
  if (!key.startsWith(OPEN_WORK)) return null;

  const [connectionId, externalId, repo, item, ...rest] = key.slice(OPEN_WORK.length).split(' ');
  if (!connectionId || !externalId || !repo || !item || rest.length) return null;

  return { connectionId, externalId, repo, item };
}

// Someone has these open: a repository (its list), `<repo>#<number>`, or a work's page (openWorkKey).
export function touchViewing(db: Db, keys: string[], now = Date.now()): void {
  const due = [...new Set(keys)].filter((key) => now - (said.get(key) ?? 0) >= SAID_EVERY_MS).sort();
  if (!due.length) return;

  for (const [key, at] of said) if (now - at > VIEWING_MS) said.delete(key);
  for (const key of due) said.set(key, now);
  const seen_at = new Date(now).toISOString();
  void db
    .insertInto('viewing')
    .values(due.map((key) => ({ key, seen_at })))
    .onConflict((oc) => oc.column('key').doUpdateSet({ seen_at }))
    .execute()
    .catch((error: unknown) => log.error('tablero: no se pudo anotar qué está abierto', error));
}

export async function viewingNow(db: Db, now = Date.now()): Promise<Set<string>> {
  const rows = await db
    .selectFrom('viewing')
    .select('key')
    .where('seen_at', '>', new Date(now - VIEWING_MS))
    .execute();

  return new Set(rows.map((r) => r.key));
}

// The items someone was working with and has closed, or left without using:
// the latest ones opened, by the same keys. Without the repositories, which
// every open dashboard says.
export async function workingNow(db: Db, now = Date.now()): Promise<Set<string>> {
  const rows = await db
    .selectFrom('viewing')
    .select('key')
    .where('seen_at', '>', new Date(now - WORKING_MS))
    .where('seen_at', '<=', new Date(now - VIEWING_MS))
    .where((eb) => eb.or([eb('key', 'like', '%#%'), eb('key', 'like', `${OPEN_WORK}%`)]))
    .orderBy('seen_at', 'desc')
    .limit(MOST_WORKING)
    .execute();

  return new Set(rows.map((r) => r.key));
}

export async function typicalChecks(db: Db): Promise<Map<string, number>> {
  const rows = await db.selectFrom('check_times').selectAll().execute();

  return new Map(rows.map((r) => [r.repo, r.seconds * 1000]));
}

// The last ones weigh more: a repository's checks change with its code.
export async function learnChecks(db: Db, repo: string, ms: number): Promise<void> {
  const seconds = Math.max(1, Math.round(ms / 1000));
  await db
    .insertInto('check_times')
    .values({ repo, seconds })
    .onConflict((oc) => oc.column('repo').doUpdateSet({ seconds: sql`round(check_times.seconds * 0.7 + excluded.seconds * 0.3)::integer` }))
    .execute();
}

const KEEP_CALLS_DAYS = 14;

export async function pruneWatch(db: Db): Promise<void> {
  await db
    .deleteFrom('viewing')
    .where('seen_at', '<', sql<Date>`now() - interval '1 day'`)
    .execute();
  await db
    .deleteFrom('integration_calls')
    .where('hour', '<', sql<Date>`now() - make_interval(days => ${KEEP_CALLS_DAYS})`)
    .execute();
}
