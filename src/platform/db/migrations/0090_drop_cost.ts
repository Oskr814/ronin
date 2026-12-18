import type { Kysely } from 'kysely';

// What a run would have cost on the API (#1098): ronin doesn't keep it
// anymore. With a subscription what counts is the quota, which it measures
// apart (claude_usage). The column goes from every table that had it.
const NULLABLE = ['runs', 'pr_questions', 'pr_changes'];
const ZERO = ['live_sessions', 'spec_sessions', 'conversation_sessions'];

export async function up(db: Kysely<unknown>): Promise<void> {
  for (const table of [...NULLABLE, ...ZERO]) await db.schema.alterTable(table).dropColumn('cost_usd').execute();
}

// Back, as they were made, but empty: what they had is gone.
export async function down(db: Kysely<unknown>): Promise<void> {
  for (const table of NULLABLE) await db.schema.alterTable(table).addColumn('cost_usd', 'double precision').execute();
  for (const table of ZERO) {
    await db.schema
      .alterTable(table)
      .addColumn('cost_usd', 'double precision', (c) => c.notNull().defaultTo(0))
      .execute();
  }
}
