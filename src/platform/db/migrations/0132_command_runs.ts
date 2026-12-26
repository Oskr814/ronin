import { sql, type Kysely } from 'kysely';

// Every run that answers what was asked from the tablero, in the order they
// started: a preview takes several, one after another, and `run_id` keeps
// only the first. What's watched live is the one going on.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('commands')
    .addColumn('run_ids', 'jsonb', (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    .execute();
  await sql`update commands set run_ids = jsonb_build_array(run_id) where run_id is not null`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('commands').dropColumn('run_ids').execute();
}
