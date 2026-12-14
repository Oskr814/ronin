import { sql, type Kysely } from 'kysely';

// The GitHub tokens the dashboard handed out when it logged in with GitHub
// (0016). Since its own login (#617) nobody writes them: what the dashboard
// does on GitHub as a person goes with the account they connected in «Mis
// cuentas» (person_accounts), and the registry stopped falling back to
// these (#970). The tokens left behind are of sessions long gone.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('dashboard_tokens').ifExists().execute();
}

// Back, empty: the tokens are gone with the table.
export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('dashboard_tokens')
    .addColumn('token_hash', 'text', (c) => c.primaryKey())
    .addColumn('login', 'text', (c) => c.notNull())
    .addColumn('token', 'text', (c) => c.notNull())
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await db.schema.createIndex('dashboard_tokens_login').on('dashboard_tokens').columns(['login', 'created_at']).execute();
}
