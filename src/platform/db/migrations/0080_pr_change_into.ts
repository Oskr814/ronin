import { sql, type Kysely } from 'kysely';

// Sending the changes asked of a PR's companion into a commit the PR already
// has (#1028): `into_sha` is that commit, folded in with a fixup. Null, as
// before: a new commit or one per change (`squash`).
//
// The changes kept apart until now went to `<rama>-vivo` after an hour
// without anyone touching them, and the tablero stopped showing them half an
// hour later. From here on, kept ones show until someone brings them back or
// drops them: the old ones, never shown, stay on their branch and leave the
// list.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('pr_change_actions').addColumn('into_sha', 'text').execute();
  await sql`update pr_changes set status = 'discarded' where status = 'kept'`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('pr_change_actions').dropColumn('into_sha').execute();
}
