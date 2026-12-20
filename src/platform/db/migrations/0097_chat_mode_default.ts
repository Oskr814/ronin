import { sql, type Kysely } from 'kysely';

// The mode of a person's chat is null until they choose one (#1160): the
// page has the default, Cambiar where ronin can change the branch. The ones
// kept as 'ask' don't say whether they were chosen, so they start over.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table conversation_sessions alter column mode drop not null, alter column mode drop default`.execute(db);
  await sql`update conversation_sessions set mode = null where mode = 'ask'`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`update conversation_sessions set mode = 'ask' where mode is null`.execute(db);
  await sql`alter table conversation_sessions alter column mode set default 'ask', alter column mode set not null`.execute(db);
}
