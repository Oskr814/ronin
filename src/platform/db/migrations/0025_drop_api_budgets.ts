import { sql, type Kysely } from 'kysely';

// The API fallback (#421) is gone (#508): nothing spends by API anymore, so
// what each repo spent that way goes. runs.billing stays: the runs that went
// by API before keep saying so, and Métricas → Suscripción still leaves them
// out of the subscription's use.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('api_budgets').ifExists().execute();
}

// Back as 0010 made it, empty.
export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('api_budgets')
    .addColumn('repo', 'text', (c) => c.primaryKey())
    .addColumn('spent_usd', 'double precision', (c) => c.notNull().defaultTo(0))
    .addColumn('reset_at', 'timestamptz')
    .addColumn('reset_by', 'text')
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
}
