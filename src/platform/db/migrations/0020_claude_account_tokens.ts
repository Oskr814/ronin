import { sql, type Kysely } from 'kysely';

// The token each Claude account runs with (platform/claude/claude-tokens.ts):
// the one `claude setup-token` gives, sealed, set from Ajustes → Cuentas de
// Claude. By account name, as claude_account_plans.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('claude_account_tokens')
    .addColumn('account', 'text', (c) => c.primaryKey())
    .addColumn('token', 'text', (c) => c.notNull())
    .addColumn('updated_by', 'text', (c) => c.notNull())
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('claude_account_tokens').execute();
}
