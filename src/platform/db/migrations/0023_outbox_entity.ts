import { sql, type Kysely } from 'kysely';

// The outbox's dispatcher (#501, docs/INTEGRATIONS.md §7): each write says
// which work or change of the model it concerns, so a write that can't go
// out becomes a block on that thing (blocks takes only those two), and the
// writes about one thing go out in the order they were noted. Columns and
// not a key of the payload: the dispatcher filters and orders by them, and
// the payload is the operation's own input.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('outbox')
    .addColumn('entity_type', 'text', (c) => c.check(sql`entity_type in ('work', 'change')`))
    .addColumn('entity_id', 'bigint')
    .execute();
  await db.schema
    .alterTable('outbox')
    .addCheckConstraint('outbox_entity', sql`(entity_type is null) = (entity_id is null)`)
    .execute();

  // The older unfinished writes about the same thing, which hold a newer one.
  await sql`create index outbox_entity_open on outbox (connection_id, entity_type, entity_id, id) where state in ('pending', 'sending')`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index outbox_entity_open`.execute(db);
  await db.schema.alterTable('outbox').dropConstraint('outbox_entity').execute();
  await db.schema.alterTable('outbox').dropColumn('entity_type').dropColumn('entity_id').execute();
}
