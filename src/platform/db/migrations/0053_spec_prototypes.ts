import { sql, type Kysely } from 'kysely';

// The prototypes of a spec's conversation (#801): asked for in the
// conversation, made on the app with the portal's engine, an adjustment
// starting from the one before it. The images and the diff are published in
// the evidence branch; the diff stays here too, for the next adjustment.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('spec_prototypes')
    .addColumn('session_id', 'text', (c) => c.notNull().references('spec_sessions.id').onDelete('cascade'))
    .addColumn('n', 'integer', (c) => c.notNull())
    // The one it adjusts: its diff is where it starts.
    .addColumn('from_n', 'integer')
    // What it has to show, as the spec's agent wrote it.
    .addColumn('instruction', 'text', (c) => c.notNull())
    .addColumn('requested_by', 'text', (c) => c.notNull())
    // 'queued', 'running', 'done', 'failed'.
    .addColumn('status', 'text', (c) => c.notNull().defaultTo('queued'))
    // For whoever asked, and for the team (technical).
    .addColumn('message', 'text')
    .addColumn('summary', 'text')
    // { kind: 'antes' | 'despues', url, note?, viewport } each, published.
    .addColumn('shots', 'jsonb', (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    // The whole change from the base, and where it was published.
    .addColumn('patch', 'text')
    .addColumn('patch_url', 'text')
    .addColumn('error', 'text')
    // The spec's agent was told how it went.
    .addColumn('told', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('ended_at', 'timestamptz')
    .addPrimaryKeyConstraint('spec_prototypes_pk', ['session_id', 'n'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('spec_prototypes').execute();
}
