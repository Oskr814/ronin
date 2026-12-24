import { sql, type Kysely } from 'kysely';

// The GitHub tokens the dashboard handed out at login, sealed
// (apps/api/http/tokens.ts): GitHub keeps ten per person for an OAuth App
// and revokes the oldest past that, so ronin revokes the ones no session can
// use anymore. By the token's hash, to forget one without opening them all.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('dashboard_tokens')
    .addColumn('token_hash', 'text', (c) => c.primaryKey())
    .addColumn('login', 'text', (c) => c.notNull())
    .addColumn('token', 'text', (c) => c.notNull())
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await db.schema.createIndex('dashboard_tokens_login').on('dashboard_tokens').columns(['login', 'created_at']).execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('dashboard_tokens').execute();
}
