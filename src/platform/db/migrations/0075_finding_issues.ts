import { sql, type Kysely } from 'kysely';

// The issue an exploration opened for each finding (#970): ronin found it
// on GitHub by its ronin:propuesta label and the finding's key in its
// body, and doesn't use labels anymore. `finding` is the finding's key
// (`<app>/<id>`, domains/explorations/pr.ts's findingIssueKey without its
// prefix) and `issue` what the finding keeps: the issue's number on
// GitHub, or the work's key in another tracker (ENG-12).
//
// A migration can't read GitHub: the first exploration of a repo after the
// update brings the issues with the label once (domains/explorations/
// finding-issues.ts), and from then on this is all ronin reads.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('finding_issues')
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('finding', 'text', (c) => c.notNull())
    .addColumn('issue', 'text', (c) => c.notNull())
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('finding_issues_pk', ['repo', 'finding'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('finding_issues').execute();
}
