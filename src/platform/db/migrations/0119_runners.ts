import { sql, type Kysely } from 'kysely';

// The machines that run a workspace's work (#1340), each of one workspace
// only. One is added with a code of one use, kept as its hash, that the
// machine changes for a credential of its own, kept as its hash too. Two
// pauses, so whoever has the machine decides over theirs: an admin's from
// the dashboard doesn't lift it.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('runners')
    .addColumn('id', 'bigint', (c) => c.primaryKey().generatedAlwaysAsIdentity())
    .addColumn('workspace_id', 'bigint', (c) => c.notNull().references('workspaces.id').onDelete('cascade'))
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('slots', 'integer', (c) => c.notNull().check(sql`slots between 1 and 8`))
    .addColumn('code_hash', 'text', (c) => c.unique())
    .addColumn('code_expires_at', 'timestamptz')
    .addColumn('secret_hash', 'text', (c) => c.unique())
    .addColumn('joined_at', 'timestamptz')
    .addColumn('last_seen_at', 'timestamptz')
    .addColumn('machine', 'jsonb')
    .addColumn('paused_at', 'timestamptz')
    .addColumn('machine_paused_at', 'timestamptz')
    .addColumn('created_by', 'text', (c) => c.notNull())
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('runners_workspace_name', ['workspace_id', 'name'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('runners').execute();
}
