import { sql, type Kysely } from 'kysely';

// The models of each agent account (#1019), as the agent said them the last
// time ronin asked (platform/agents/agent-models.ts): `integration` is the
// agent ('claude', 'codex') and `account` its account's name. `models` is
// the last list that came back, `measured_at` when; `tried_at` and `error`,
// the last time it was asked, which may have failed and left the list as
// it was.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('agent_models')
    .addColumn('integration', 'text', (c) => c.notNull())
    .addColumn('account', 'text', (c) => c.notNull())
    .addColumn('models', 'jsonb', (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    .addColumn('measured_at', 'timestamptz')
    .addColumn('tried_at', 'timestamptz', (c) => c.notNull())
    .addColumn('error', 'text')
    .addPrimaryKeyConstraint('agent_models_pk', ['integration', 'account'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('agent_models').execute();
}
