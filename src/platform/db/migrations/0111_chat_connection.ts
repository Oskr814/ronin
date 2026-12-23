import { sql, type Kysely } from 'kysely';

// The agent connection a person chose for their session of a conversation
// (#1302): null, the workspace's default. `agent` keeps saying which one
// made its agent's session, to know whether it can go on with it.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table conversation_sessions add column connection_id bigint references connections(id) on delete set null`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table conversation_sessions drop column connection_id`.execute(db);
}
