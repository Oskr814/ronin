import { sql, type Kysely } from 'kysely';

// What each person of the team follows to see to it later: an issue, a
// pull request or a portal request, in their own list in the sidebar.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('follows')
    // Who follows it: the login of the dashboard's session.
    .addColumn('login', 'text', (c) => c.notNull())
    // The dashboard's id: owner/repo#12, <workspace>/ENG-12, or P-12 for a request.
    .addColumn('item', 'text', (c) => c.notNull())
    // 'issue', 'pr' or 'request'.
    .addColumn('kind', 'text', (c) => c.notNull())
    .addColumn('repo', 'text', (c) => c.notNull())
    // As it was when followed, for when the sidebar no longer has it.
    .addColumn('title', 'text', (c) => c.notNull())
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('follows_pk', ['login', 'item'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('follows').execute();
}
