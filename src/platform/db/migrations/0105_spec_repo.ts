import { sql, type Kysely } from 'kysely';

// The specs' git of a workspace (#1141): the folder of config.specsDir a
// session writes to. Null for the ones before it, which went to a branch of
// the product repo and its pull request.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table spec_sessions add column spec_repo text`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table spec_sessions drop column spec_repo`.execute(db);
}
