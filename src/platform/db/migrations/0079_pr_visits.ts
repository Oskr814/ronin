import { sql, type Kysely } from 'kysely';

// The head of a pull request each person last saw in Archivos (#955): what
// changed since then goes back to not viewed, and the commit selector
// offers «Desde tu última visita».
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('pr_visits')
    // Who saw it: the login of the dashboard's session.
    .addColumn('login', 'text', (c) => c.notNull())
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('pr', 'integer', (c) => c.notNull())
    .addColumn('head_sha', 'text', (c) => c.notNull())
    .addColumn('visited_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('pr_visits_pk', ['login', 'repo', 'pr'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('pr_visits').execute();
}
