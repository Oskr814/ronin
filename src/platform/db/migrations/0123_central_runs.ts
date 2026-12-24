import { sql, type Kysely } from 'kysely';

// How much a workspace with runners uses the central node (#1340): as any
// of them, only when they're busy, or never. 'busy' is what it did until now.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('workspaces')
    .addColumn('central_runs', 'text', (c) =>
      c
        .notNull()
        .defaultTo('busy')
        .check(sql`central_runs in ('any', 'busy', 'never')`),
    )
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('workspaces').dropColumn('central_runs').execute();
}
