import { sql, type Kysely } from 'kysely';

// The actions a run on another machine asks for (#1340): the machine leaves
// each one here and ronin's process that waits for the run answers it.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('runner_run_calls')
    .addColumn('id', 'bigint', (c) => c.primaryKey().generatedAlwaysAsIdentity())
    .addColumn('runner_run_id', 'bigint', (c) => c.notNull().references('runner_runs.id').onDelete('cascade'))
    // The machine's: a call it sends again is the same one.
    .addColumn('call_id', 'uuid', (c) => c.notNull())
    .addColumn('call', 'jsonb', (c) => c.notNull())
    .addColumn('answer', 'jsonb')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('runner_run_calls_call', ['runner_run_id', 'call_id'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('runner_run_calls').execute();
}
