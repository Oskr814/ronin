import { sql, type Kysely } from 'kysely';

// What someone asks of a spec's prototype in «Ajustar en vivo» (#931): each
// one a change, made in order by the prototype's agent, and a version of the
// prototype when it comes out. The spec's agent hears of them in its next
// turn.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('spec_prototype_asks')
    .addColumn('id', 'bigserial', (c) => c.primaryKey())
    .addColumn('session_id', 'text', (c) => c.notNull().references('spec_sessions.id').onDelete('cascade'))
    .addColumn('n', 'integer', (c) => c.notNull())
    .addColumn('author', 'text', (c) => c.notNull())
    .addColumn('text', 'text', (c) => c.notNull())
    // The element pointed at: { label, selector? }.
    .addColumn('pick', 'jsonb')
    // 'queued', 'working', 'done', 'failed'.
    .addColumn('status', 'text', (c) => c.notNull().defaultTo('queued'))
    .addColumn('reply', 'text')
    // The prototype's version it made.
    .addColumn('version', 'integer')
    // The spec's agent heard of it.
    .addColumn('told', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('ended_at', 'timestamptz')
    .execute();
  await db.schema.createIndex('spec_prototype_asks_session').on('spec_prototype_asks').columns(['session_id', 'n', 'id']).execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('spec_prototype_asks').execute();
}
