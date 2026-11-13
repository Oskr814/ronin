import type { Kysely } from 'kysely';

// A change keeps whether it's a draft (#501, S3 step 3): a work is in
// review when every task still to merge has its change open and out of
// draft, waiting on people (docs/INTEGRATIONS.md §3), and the core works
// that out from its own tables. The import fills it from GitHub's isDraft.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('changes')
    .addColumn('draft', 'boolean', (c) => c.notNull().defaultTo(false))
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('changes').dropColumn('draft').execute();
}
