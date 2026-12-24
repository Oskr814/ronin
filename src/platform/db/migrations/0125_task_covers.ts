import { sql, type Kysely } from 'kysely';

// The spec's requirements each part covers (#1355), as data: its title and
// its detail say what it does without citing them, and its issue neither.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('tasks')
    .addColumn('covers', 'jsonb', (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('tasks').dropColumn('covers').execute();
}
