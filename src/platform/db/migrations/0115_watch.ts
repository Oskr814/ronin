import type { Kysely } from 'kysely';

// What the periodic queries need to know (#1293, step 4), across the API's
// process and the runner's:
// - `viewing`: what someone has open (a repository, one of its issues or pull
//   requests), and when it was last asked for. What's looked at is asked sooner.
// - `check_times`: how long a repository's checks usually take, in seconds.
// - `integration_calls`: how many calls went to each integration, by hour,
//   and how many of them were answered «nothing changed».
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('viewing')
    .addColumn('key', 'text', (c) => c.primaryKey())
    .addColumn('seen_at', 'timestamptz', (c) => c.notNull())
    .execute();
  await db.schema
    .createTable('check_times')
    .addColumn('repo', 'text', (c) => c.primaryKey())
    .addColumn('seconds', 'integer', (c) => c.notNull())
    .execute();
  await db.schema
    .createTable('integration_calls')
    .addColumn('hour', 'timestamptz', (c) => c.notNull())
    .addColumn('integration', 'text', (c) => c.notNull())
    .addColumn('calls', 'integer', (c) => c.notNull())
    .addColumn('unchanged', 'integer', (c) => c.notNull())
    .addPrimaryKeyConstraint('integration_calls_pkey', ['hour', 'integration'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  for (const table of ['integration_calls', 'check_times', 'viewing']) await db.schema.dropTable(table).execute();
}
