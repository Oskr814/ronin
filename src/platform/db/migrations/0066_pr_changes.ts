import { sql, type Kysely } from 'kysely';

// Changes asked of a PR's companion (#898, part 6): each one a commit in
// the PR's workshop, not pushed until someone sends them; and what's asked
// of those commits (send, discard, undo the last, keep them on a branch
// apart), done by the companion's process, the only one that touches the
// workshop. `changes_at` on the companion's row: when its owner last did
// something with them, for the hour after which they're kept apart.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('pr_changes')
    .addColumn('id', 'bigserial', (c) => c.primaryKey())
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('pr', 'integer', (c) => c.notNull())
    .addColumn('head_sha', 'text', (c) => c.notNull())
    .addColumn('path', 'text')
    .addColumn('line_from', 'integer')
    .addColumn('line_to', 'integer')
    .addColumn('quote', 'text', (c) => c.notNull().defaultTo(''))
    .addColumn('request', 'text', (c) => c.notNull())
    .addColumn('status', 'text', (c) => c.notNull())
    .addColumn('reply', 'text')
    .addColumn('subject', 'text')
    .addColumn('commit_sha', 'text')
    .addColumn('files', 'jsonb')
    .addColumn('error', 'text')
    .addColumn('cost_usd', 'double precision')
    .addColumn('asked_by', 'text', (c) => c.notNull())
    .addColumn('asked_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('done_at', 'timestamptz')
    .execute();
  await db.schema.createIndex('pr_changes_pr').on('pr_changes').columns(['repo', 'pr', 'asked_at']).execute();
  await db.schema
    .createTable('pr_change_actions')
    .addColumn('id', 'bigserial', (c) => c.primaryKey())
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('pr', 'integer', (c) => c.notNull())
    .addColumn('action', 'text', (c) => c.notNull())
    .addColumn('message', 'text')
    .addColumn('squash', 'boolean', (c) => c.notNull().defaultTo(true))
    .addColumn('status', 'text', (c) => c.notNull())
    .addColumn('result', 'text')
    .addColumn('error', 'text')
    .addColumn('asked_by', 'text', (c) => c.notNull())
    .addColumn('asked_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('done_at', 'timestamptz')
    .execute();
  await db.schema.createIndex('pr_change_actions_pr').on('pr_change_actions').columns(['repo', 'pr', 'asked_at']).execute();
  await db.schema.alterTable('pr_companions').addColumn('changes_at', 'timestamptz').execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('pr_companions').dropColumn('changes_at').execute();
  await db.schema.dropTable('pr_change_actions').execute();
  await db.schema.dropTable('pr_changes').execute();
}
