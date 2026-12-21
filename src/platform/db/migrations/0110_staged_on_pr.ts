import { sql, type Kysely } from 'kysely';

// A commit ronin stages on a pull request it already published (#1256):
// its number, so ronin pushes it there instead of opening one, and the
// findings that the review of the new commits says they fixed, closed once
// the commit is on the pull request. `held`: the answers of the run that
// staged it (pr.reply, pr.comment, pr.resolve-thread), sent after the push.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table staged_changes add column pr_number integer`.execute(db);
  await sql`alter table staged_changes add column review_resolved jsonb`.execute(db);
  await sql`alter table staged_changes add column held jsonb`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table staged_changes drop column held`.execute(db);
  await sql`alter table staged_changes drop column review_resolved`.execute(db);
  await sql`alter table staged_changes drop column pr_number`.execute(db);
}
