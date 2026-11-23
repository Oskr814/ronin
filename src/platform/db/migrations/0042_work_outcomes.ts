import { sql, type Kysely } from 'kysely';

// What came of each change ronin made (#739): its scope as estimated before
// the code (a portal request's technical proposal) and as the merged diff
// shows it, why, and what of the diff the proposal didn't foresee. One row
// per merged PR: what autonomy is earned from, per app and scope.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('work_outcomes')
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('pr', 'integer', (c) => c.notNull())
    .addColumn('app', 'text')
    // 'portal' (a request's) or 'issue' (one the team delegated).
    .addColumn('source', 'text', (c) => c.notNull())
    .addColumn('request_number', 'integer')
    .addColumn('issue_number', 'integer')
    .addColumn('estimated_scope', 'text')
    .addColumn('actual_scope', 'text', (c) => c.notNull())
    .addColumn('reasons', 'jsonb', (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    // The diff's code files and zones the technical proposal didn't name.
    .addColumn('deviation', 'jsonb')
    .addColumn('files', 'integer', (c) => c.notNull())
    .addColumn('merged_at', 'timestamptz', (c) => c.notNull())
    .addColumn('recorded_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('work_outcomes_pk', ['repo', 'pr'])
    .execute();
  await db.schema.createIndex('work_outcomes_repo_app').on('work_outcomes').columns(['repo', 'app', 'merged_at']).execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('work_outcomes').execute();
}
