import { sql, type Kysely } from 'kysely';

// The detail of each slice of a plan (#1002): what it covers, its
// acceptance criteria and what it touches (`body`, Markdown), and the
// positions of the slices it needs (`depends_on`). A plan that left only
// titles keeps them without detail.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('tasks')
    .addColumn('body', 'text')
    .addColumn('depends_on', 'jsonb', (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('tasks').dropColumn('body').dropColumn('depends_on').execute();
}
