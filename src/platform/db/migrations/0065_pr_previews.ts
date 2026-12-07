import { sql, type Kysely } from 'kysely';

// A PR's preview (#898, part 4): up or paused, from the PR's workshop. It
// was a preview.json next to its checkout; in a table, the limits count
// the previews up per workspace and per installation, and the tablero
// reads them without walking the disk. A preview taken down has no row.
// The limit per repo gave way to one per workspace and one in all: its
// saved value goes (settings_log keeps it).
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`delete from settings where key = 'preview.maxPerRepo'`.execute(db);
  await db.schema
    .createTable('pr_previews')
    .addColumn('repo', 'text', (c) => c.notNull())
    .addColumn('pr', 'integer', (c) => c.notNull())
    .addColumn('status', 'text', (c) => c.notNull())
    .addColumn('dir', 'text', (c) => c.notNull())
    .addColumn('state', 'jsonb', (c) => c.notNull())
    .addColumn('changed_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('pr_previews_pk', ['repo', 'pr'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('pr_previews').execute();
}
