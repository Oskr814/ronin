import { sql, type Kysely } from 'kysely';

// Who a session's process is, beyond its pid (#1159): after the machine
// restarts another process may have the same one, and the session would look
// up for good. The mark is workers/process.ts's. One kept before this has
// none, and counts as gone: its process went with the deploy that brings this.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table conversation_sessions add column pid_mark text`.execute(db);
  await sql`alter table spec_sessions add column pid_mark text`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table conversation_sessions drop column pid_mark`.execute(db);
  await sql`alter table spec_sessions drop column pid_mark`.execute(db);
}
