import { sql, type Kysely } from 'kysely';

// What the dashboard lists of a repository (#1293, step 2), kept in the
// base and not only in the server's memory: its pull requests, whoever
// opened them, and its issues by number, the open ones and the latest
// closed. `changes` and `works` stay ronin's own; these are the
// repository's, as its integrations last gave them. `position`: the order
// they were given in. `repo_reads`: when each repository was last read.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('repo_reads')
    .addColumn('repo', 'text', (c) => c.primaryKey())
    .addColumn('read_at', 'timestamptz', (c) => c.notNull())
    .execute();
  await db.schema
    .createTable('repo_changes')
    .addColumn('repo', 'text', (c) => c.notNull().references('repo_reads.repo').onDelete('cascade'))
    .addColumn('number', 'integer', (c) => c.notNull())
    .addColumn('position', 'integer', (c) => c.notNull())
    // open, merged or closed.
    .addColumn('state', 'text', (c) => c.notNull())
    .addColumn('title', 'text', (c) => c.notNull())
    // The rest of an open one, as the dashboard lists it (OpenPr); null once it ended.
    .addColumn('shown', 'jsonb')
    // The repository's issues it closes, by number.
    .addColumn('closes', 'jsonb', (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    .addPrimaryKeyConstraint('repo_changes_pkey', ['repo', 'number'])
    .execute();
  await db.schema
    .createTable('repo_issues')
    .addColumn('repo', 'text', (c) => c.notNull().references('repo_reads.repo').onDelete('cascade'))
    .addColumn('number', 'integer', (c) => c.notNull())
    .addColumn('position', 'integer', (c) => c.notNull())
    // open, completed or not_planned.
    .addColumn('state', 'text', (c) => c.notNull())
    .addColumn('title', 'text', (c) => c.notNull())
    .addColumn('url', 'text', (c) => c.notNull().defaultTo(''))
    // The pull request that closed it.
    .addColumn('closed_by', 'integer')
    .addPrimaryKeyConstraint('repo_issues_pkey', ['repo', 'number'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('repo_issues').execute();
  await db.schema.dropTable('repo_changes').execute();
  await db.schema.dropTable('repo_reads').execute();
}
