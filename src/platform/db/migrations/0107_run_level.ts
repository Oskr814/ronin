import { sql, type Kysely } from 'kysely';

// The level of ronin's a run went at (#1137), next to its model and effort:
// what each run shows. Null for a model chosen outside the levels, and for
// the runs before.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table runs add column level text`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table runs drop column level`.execute(db);
}
