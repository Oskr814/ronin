import { sql, type Kysely } from 'kysely';

// The agent's session that presented a PR (#841): its questions go on from
// a copy of it, instead of reading the diff again.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table pr_presentations add column agent_session text`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table pr_presentations drop column agent_session`.execute(db);
}
