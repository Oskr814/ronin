import { sql, type Kysely } from 'kysely';

// The dashboard's sessions (apps/api/http/sessions.ts): the cookie carries a
// random id, and only its hash is kept here, with whose it is and until
// when. Logging out, logging in again or GitHub refusing the token deletes
// the row, and the cookie stops working although it still decrypts.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('dashboard_sessions')
    .addColumn('session_hash', 'text', (c) => c.primaryKey())
    .addColumn('login', 'text', (c) => c.notNull())
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('expires_at', 'timestamptz', (c) => c.notNull())
    .execute();
  await db.schema.createIndex('dashboard_sessions_login').on('dashboard_sessions').column('login').execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('dashboard_sessions').execute();
}
