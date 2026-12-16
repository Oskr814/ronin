import type { Kysely } from 'kysely';

// The plan of each Claude account as Anthropic said it (#1050), asked with
// the account's token (platform/claude/claude-profile.ts): `plan` is the id
// of claude-plans.ts's PLANS, `read_at` when it was read. It replaces the
// plan chosen by hand (claude_account_plans), which is no longer read.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('claude_account_profiles')
    .addColumn('account', 'text', (c) => c.primaryKey())
    .addColumn('plan', 'text', (c) => c.notNull())
    .addColumn('read_at', 'timestamptz', (c) => c.notNull())
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('claude_account_profiles').execute();
}
