import type { Kysely } from 'kysely';

// The last version each person was told about (#1357): the notice of a new
// one comes out once per person, on whatever device they see it first.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('seen_versions')
    .addColumn('login', 'text', (c) => c.primaryKey())
    .addColumn('version', 'text', (c) => c.notNull())
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('seen_versions').execute();
}
