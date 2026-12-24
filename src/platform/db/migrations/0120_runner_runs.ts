import { sql, type Kysely } from 'kysely';

// The runs a workspace's runners have now (#1340), one row each while it
// goes: ronin's process that waits for it writes it and deletes it. Never a
// credential: those are opened when the machine takes the run.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('runner_runs')
    .addColumn('id', 'bigint', (c) => c.primaryKey().generatedAlwaysAsIdentity())
    .addColumn('runner_id', 'bigint', (c) => c.notNull().references('runners.id').onDelete('cascade'))
    .addColumn('run_id', 'text', (c) => c.notNull().unique())
    .addColumn('launch', 'jsonb', (c) => c.notNull())
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('claimed_at', 'timestamptz')
    // The last time the machine, and the process that waits, said they're there.
    .addColumn('seen_at', 'timestamptz')
    .addColumn('waited_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('cancelled_at', 'timestamptz')
    .addColumn('ended', 'jsonb')
    .execute();
  await db.schema.createIndex('runner_runs_runner').on('runner_runs').column('runner_id').execute();
  await db.schema
    .createTable('runner_run_events')
    .addColumn('id', 'bigint', (c) => c.primaryKey().generatedAlwaysAsIdentity())
    .addColumn('runner_run_id', 'bigint', (c) => c.notNull().references('runner_runs.id').onDelete('cascade'))
    .addColumn('event', 'jsonb', (c) => c.notNull())
    .execute();
  await db.schema.createIndex('runner_run_events_run').on('runner_run_events').columns(['runner_run_id', 'id']).execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('runner_run_events').execute();
  await db.schema.dropTable('runner_runs').execute();
}
