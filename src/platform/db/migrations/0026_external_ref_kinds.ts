import { sql, type Kysely } from 'kysely';

// External refs take the integration contract's kinds (#501, S3 step 1,
// docs/INTEGRATIONS.md §4): what a ref points at in ronin's terms (work,
// change, comment, notification) and not in the integration's, so a work's
// issue is the same kind in GitHub, Linear or JIRA. The model's import
// wrote GitHub's and Linear's issues as `issue` and pull requests as
// `pull_request`.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`update external_refs set kind = 'work' where kind = 'issue'`.execute(db);
  await sql`update external_refs set kind = 'change' where kind = 'pull_request'`.execute(db);
}

// Only what was a work's or a change's: the adapters' own refs (comments)
// keep theirs.
export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`update external_refs set kind = 'issue' where kind = 'work' and entity_type = 'work'`.execute(db);
  await sql`update external_refs set kind = 'pull_request' where kind = 'change' and entity_type = 'change'`.execute(db);
}
