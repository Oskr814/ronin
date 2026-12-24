import { sql, type Kysely } from 'kysely';

// Novedades (#462): what each release brought, written for the people of the
// portal. One row per repo and tag, its entry as a jsonb document.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('portal_updates')
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('tag', 'text', (c) => c.notNull())
    .addColumn('data', 'jsonb', (c) => c.notNull())
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('portal_updates_pk', ['repo', 'tag'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('portal_updates').execute();
}
