import { sql, type Kysely } from 'kysely';

// What a run going on has changed so far (#1345), one row each while it
// goes: its process writes it, the dashboard reads it, and it goes with the run.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('run_changes')
    .addColumn('run_id', 'text', (c) => c.primaryKey())
    .addColumn('version', 'text', (c) => c.notNull())
    .addColumn('commits', 'integer', (c) => c.notNull())
    .addColumn('files', 'jsonb', (c) => c.notNull())
    .addColumn('read_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('run_changes').execute();
}
