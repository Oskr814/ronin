import type { Kysely } from 'kysely';

// The slugs a workspace had before (#662): any workspace's slug can change
// now, and a link or a call with the old one still finds it
// (registry/credentials.ts's workspaceBySlug). A slug taken again by
// another workspace stops being an alias.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('workspace_slug_aliases')
    .addColumn('slug', 'text', (c) => c.primaryKey())
    .addColumn('workspace_id', 'bigint', (c) => c.notNull().references('workspaces.id').onDelete('cascade'))
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('workspace_slug_aliases').execute();
}
