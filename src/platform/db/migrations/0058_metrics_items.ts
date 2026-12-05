import { sql, type Kysely } from 'kysely';

// What Métricas knows of each workspace's work (#839): the works of its
// tracker, the changes and releases of its repos, as their integration
// told them (contract/activity.ts), one row each. Where each read left off
// goes in sync_cursors. It replaces the files of METRICS_DATA_DIR, which
// are left where they are.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('metrics_items')
    .addColumn('workspace_id', 'bigint', (c) => c.notNull().references('workspaces.id').onDelete('cascade'))
    .addColumn('kind', 'text', (c) => c.notNull())
    .addColumn('key', 'text', (c) => c.notNull())
    .addColumn('connection_id', 'bigint', (c) => c.notNull().references('connections.id').onDelete('cascade'))
    .addColumn('data', 'jsonb', (c) => c.notNull())
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('metrics_items_pk', ['workspace_id', 'kind', 'key'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('metrics_items').execute();
}
