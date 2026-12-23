import { sql, type Kysely } from 'kysely';

// The page of an issue or a pull request as the dashboard last read it
// (#1293, step 3): its description and its conversation, whole, by the
// cache's key (items/detail.ts). `used_at`: when it was last read or
// written; the ones nobody opens in weeks go.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('item_docs')
    .addColumn('key', 'text', (c) => c.primaryKey())
    .addColumn('doc', 'jsonb', (c) => c.notNull())
    .addColumn('used_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await db.schema.createIndex('item_docs_used').on('item_docs').column('used_at').execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('item_docs').execute();
}
