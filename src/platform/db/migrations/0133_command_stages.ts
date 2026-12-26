import { sql, type Kysely } from 'kysely';

// What ronin did itself, without an agent, for what was asked: each try at
// bringing a preview's app up, when it started and how it ended. Its run's
// transcript shows them between its agents'.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('commands')
    .addColumn('stages', 'jsonb', (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('commands').dropColumn('stages').execute();
}
