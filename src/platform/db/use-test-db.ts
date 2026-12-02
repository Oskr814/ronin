import { afterAll, beforeAll, beforeEach } from 'vitest';
import { setDb, type Db } from './db.js';
import { testDb } from './testing.js';
import type { Database } from './schema.js';

// A test file whose code reads the process's database (#831): ronin always
// has one, so its tests do too. A schema of its own from TEST_DATABASE_URL
// (`pnpm test` starts a throwaway Postgres), set as getDb()'s, with
// `tables` emptied before each test. Only for tests: tsconfig.build leaves
// it out.
export function useTestDb(tables: Array<keyof Database> = []): () => Db {
  let db: Db | undefined;
  let drop: () => Promise<void> = async () => {};

  beforeAll(async () => {
    ({ db, drop } = await testDb());
    setDb(db);
  });

  beforeEach(async () => {
    setDb(db!);
    for (const table of tables) await db!.deleteFrom(table).execute();
  });

  afterAll(async () => {
    setDb(null);
    await drop();
  });

  return () => db!;
}
