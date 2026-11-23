import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { Database } from './schema.js';

// ronin's Postgres (#235, stage 2), through Kysely: typed queries, no ORM.
//
// DATABASE_URL in .env points at it, and ronin doesn't start without it:
// the repos, the workspaces and the team live there. Some modules still
// keep a path for its absence; tests use it (setDb(null)). Read from
// process.env, not config: config itself loads the settings from here.
//
// A small pool per process (the server, each tick, each worker), which lets
// the process exit once it's idle: a tick ends when its work does.

export type Db = Kysely<Database>;

const POOL_MAX = 4;

export function createDb(url: string, opts: { schema?: string } = {}): Db {
  const pool = new pg.Pool({
    connectionString: url,
    max: POOL_MAX,
    allowExitOnIdle: true,
    // Tests run each file in a schema of its own (testing.ts).
    ...(opts.schema ? { options: `-c search_path=${opts.schema}` } : {}),
  });
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}

let shared: Db | null | undefined;

// The process's database, or null when DATABASE_URL isn't set.
export function getDb(): Db | null {
  if (shared === undefined) shared = process.env.DATABASE_URL ? createDb(process.env.DATABASE_URL) : null;
  return shared;
}

export const NO_DATABASE = 'ronin necesita una base de datos: falta DATABASE_URL en .env (ver la documentación de la instalación)';

// The process's database, for what can't go on without one: the repos,
// the workspaces. Throws when DATABASE_URL isn't set.
export function requireDb(): Db {
  const db = getDb();
  if (!db) throw new Error(NO_DATABASE);

  return db;
}

// For tests: a database of their own, or none (null: the files).
export function setDb(db: Db | null): void {
  shared = db;
}

export async function closeDb(): Promise<void> {
  const db = shared;
  shared = undefined;
  await db?.destroy();
}
