import { sql, type Kysely } from 'kysely';

// The quota registry (#508, platform/quotas/quotas.ts): the last thing seen
// of each quota that isn't a Claude account's (those stay in claude_usage),
// as a document — the GitHub API of each login, the Actions minutes of each
// repo.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('quotas')
    .addColumn('resource', 'text', (c) => c.primaryKey())
    .addColumn('data', 'jsonb', (c) => c.notNull())
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('quotas').execute();
}
