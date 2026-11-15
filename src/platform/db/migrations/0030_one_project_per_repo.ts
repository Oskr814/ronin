import { sql, type Kysely } from 'kysely';

// A repo is in one workspace (#501, workspaces): its project is one, and
// moving it to another workspace moves that row. Until now a repo was
// unique within a workspace, with only one workspace there was.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table projects drop constraint projects_repo`.execute(db);
  await sql`alter table projects add constraint projects_repo unique (repo)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table projects drop constraint projects_repo`.execute(db);
  await sql`alter table projects add constraint projects_repo unique (workspace_id, repo)`.execute(db);
}
