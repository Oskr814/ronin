import pg from 'pg';
import { createDb } from '../src/platform/db/db.js';
import { migrateToLatest } from '../src/platform/db/migrate.js';
import { admin, TEST_DATABASE_URL, testDbNames, testDbUrl } from '../src/platform/db/testing.js';

// The tests' databases (#1006): migrated once per run into a template, and
// each file gets a copy of it (testDb), instead of every file migrating a
// schema of its own in turn. Runs at once (several worktrees on the same
// Postgres) don't touch each other: each one's names carry its pid.
export default async function setup(): Promise<(() => Promise<void>) | undefined> {
  if (!TEST_DATABASE_URL) return undefined;
  await dropLeftovers();
  const { template, prefix } = testDbNames(process.pid);
  await admin(`DROP DATABASE IF EXISTS ${template} WITH (FORCE)`);
  await admin(`CREATE DATABASE ${template}`);
  const db = createDb(testDbUrl(template));
  try {
    await migrateToLatest(db);
  } finally {
    // A template can't be copied while someone is connected to it.
    await db.destroy();
  }
  process.env.TEST_DB_TEMPLATE = template;
  process.env.TEST_DB_PREFIX = prefix;

  return async () => {
    for (const name of await databases(`${prefix}%`)) await admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  };
}

// What runs that are gone left behind: a file whose afterAll didn't end, a
// run stopped halfway. Only of a pid that no longer runs.
async function dropLeftovers(): Promise<void> {
  for (const name of await databases('t\\_%\\_%')) {
    const pid = Number(name.split('_')[1]);
    if (Number.isInteger(pid) && !alive(pid)) await admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  }
}

async function databases(like: string): Promise<string[]> {
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query<{ datname: string }>('SELECT datname FROM pg_database WHERE datname LIKE $1', [like]);

    return rows.map((r) => r.datname);
  } finally {
    await client.end();
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);

    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}
