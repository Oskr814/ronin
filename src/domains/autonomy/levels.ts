import { sql } from 'kysely';
import { getDb, type Db } from '@platform/db/db.js';
import { log } from '@platform/logger.js';
import { SCOPES, type Scope } from '@platform/agents/scope.js';

// How much review each scope of an app needs (#739). Scopes aren't steps:
// each earns its level with its own cases.
//
//   review: a dev decides, as before.
//   shadow: as before, and ronin notes whether it would have let it go,
//           to compare with what the dev decided.
//   tacit:  ronin goes on by itself; if the diff passes the gates, the PR
//           waits a window for someone to stop it, then merges. The window
//           is set per app and scope; without one, 24 hours.
//   free:   ronin goes on and, if the diff passes the gates, it merges.
//
// A person raises a level, never ronin. ronin lowers it one step at once
// when something goes wrong (someone stopped a tacit one). The ceilings are
// fixed: what's structural gets to tacit at most, and the team's never
// leaves review.

export type ReviewLevel = 'review' | 'shadow' | 'tacit' | 'free';
export const LEVELS: readonly ReviewLevel[] = ['review', 'shadow', 'tacit', 'free'];
export const CEILING: Record<Scope, ReviewLevel> = { A1: 'free', A2: 'free', A3: 'tacit', A4: 'review' };
export const TACIT_HOURS = { default: 24, min: 1, max: 168 } as const;
const HOUR_MS = 60 * 60 * 1000;

export const LEVEL_NAME: Record<ReviewLevel, string> = { review: 'con revisión', shadow: 'en sombra', tacit: 'aprobación tácita', free: 'libre' };

export interface LevelRow {
  repo: string;
  app: string;
  scope: Scope;
  level: ReviewLevel;
  since: string;
  by: string;
  why?: string;
  tacitHours?: number;
}

// The database the levels live in: none, and everything is as before.
export const autonomyDb = (): Db | null => getDb();

export const allowed = (scope: Scope, level: ReviewLevel): boolean => LEVELS.indexOf(level) <= LEVELS.indexOf(CEILING[scope]);

// A level that ronin goes on with by itself, without a dev deciding first.
export const goesAlone = (level: ReviewLevel): boolean => level === 'tacit' || level === 'free';

export async function levelOf(db: Db, at: { repo: string; app: string; scope: Scope }): Promise<ReviewLevel> {
  const row = await db
    .selectFrom('autonomy_levels')
    .select('level')
    .where('repo', '=', at.repo)
    .where('app', '=', at.app)
    .where('scope', '=', at.scope)
    .executeTakeFirst();
  const level = row?.level as ReviewLevel | undefined;

  // A ceiling that changed since it was set wins.
  return level && LEVELS.includes(level) && allowed(at.scope, level) ? level : 'review';
}

// How long a tacit change of this app and scope waits for someone to stop it.
export async function tacitWindowOf(db: Db, at: { repo: string; app: string; scope: Scope }): Promise<number> {
  const row = await db
    .selectFrom('autonomy_levels')
    .select('tacit_hours')
    .where('repo', '=', at.repo)
    .where('app', '=', at.app)
    .where('scope', '=', at.scope)
    .executeTakeFirst();

  return (row?.tacit_hours ?? TACIT_HOURS.default) * HOUR_MS;
}

export async function listLevels(db: Db, repos: string[]): Promise<LevelRow[]> {
  if (!repos.length) return [];
  const rows = await db.selectFrom('autonomy_levels').selectAll().where('repo', 'in', repos).orderBy('app').orderBy('scope').execute();

  return rows.flatMap((r) =>
    SCOPES.includes(r.scope as Scope) && LEVELS.includes(r.level as ReviewLevel)
      ? [
          {
            repo: r.repo,
            app: r.app,
            scope: r.scope as Scope,
            level: r.level as ReviewLevel,
            since: new Date(r.since).toISOString(),
            by: r.by,
            ...(r.why ? { why: r.why } : {}),
            ...(r.tacit_hours ? { tacitHours: r.tacit_hours } : {}),
          },
        ]
      : [],
  );
}

export class LevelError extends Error {}

export async function setLevel(db: Db, row: { repo: string; app: string; scope: Scope; level: ReviewLevel; by: string; why?: string }): Promise<void> {
  if (!allowed(row.scope, row.level)) throw new LevelError(`El alcance ${row.scope} llega como mucho a «${LEVEL_NAME[CEILING[row.scope]]}».`);
  const values = { repo: row.repo, app: row.app, scope: row.scope, level: row.level, by: row.by, why: row.why ?? null };
  await db
    .insertInto('autonomy_levels')
    .values(values)
    .onConflict((oc) => oc.columns(['repo', 'app', 'scope']).doUpdateSet({ ...values, since: sql`now()` }))
    .execute();
}

export const validTacitHours = (hours: unknown): hours is number =>
  Number.isInteger(hours) && (hours as number) >= TACIT_HOURS.min && (hours as number) <= TACIT_HOURS.max;

// The tacit window of a scope that already has its level. Changing it
// doesn't move a window that already started.
export async function setTacitHours(db: Db, at: { repo: string; app: string; scope: Scope }, hours: number): Promise<void> {
  if (!validTacitHours(hours)) throw new LevelError(`La espera va de ${TACIT_HOURS.min} a ${TACIT_HOURS.max} horas, en horas enteras.`);
  const done = await db
    .updateTable('autonomy_levels')
    .set({ tacit_hours: hours })
    .where('repo', '=', at.repo)
    .where('app', '=', at.app)
    .where('scope', '=', at.scope)
    .where('level', '=', 'tacit')
    .executeTakeFirst();
  if (!done.numUpdatedRows) throw new LevelError(`El alcance ${at.scope} no está en «${LEVEL_NAME.tacit}».`);
}

// One step down, by ronin, with why. Already at review: nothing to lower.
export async function lowerLevel(db: Db, at: { repo: string; app: string; scope: Scope }, why: string): Promise<ReviewLevel | null> {
  const now = await levelOf(db, at);
  if (now === 'review') return null;
  const lower = LEVELS[LEVELS.indexOf(now) - 1];
  await setLevel(db, { ...at, level: lower, by: 'ronin', why });
  log.info(`autonomía: ${at.repo} ${at.app} ${at.scope} bajó de ${now} a ${lower}: ${why}`);

  return lower;
}
