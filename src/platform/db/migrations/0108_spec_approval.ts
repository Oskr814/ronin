import { sql, type Kysely } from 'kysely';

// A spec of the specs git approved (#1141): who and when, and its work's
// start, which the tick does: waiting, started, or blocked.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table spec_sessions add column approved_by text, add column approved_at timestamptz, add column plan_state text`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table spec_sessions drop column approved_by, drop column approved_at, drop column plan_state`.execute(db);
}
