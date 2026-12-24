import { sql, type Kysely } from 'kysely';

// Until when a message of the chat waits before ronin reads it (#1356):
// meanwhile, whoever wrote it can take it back to edit it. Null on the ones
// that don't wait, and once ronin took it.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table conversation_messages add column held_until timestamptz`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table conversation_messages drop column held_until`.execute(db);
}
