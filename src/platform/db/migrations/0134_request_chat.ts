import { sql, type Kysely } from 'kysely';

// A person's request opens a conversation too (#1467), by its number (P-12):
// its issue's, once it has one.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table conversation_items drop constraint conversation_items_kind_check`.execute(db);
  await sql`alter table conversation_items add constraint conversation_items_kind_check check (kind in ('issue', 'change', 'request'))`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`delete from conversation_items where kind = 'request'`.execute(db);
  await sql`alter table conversation_items drop constraint conversation_items_kind_check`.execute(db);
  await sql`alter table conversation_items add constraint conversation_items_kind_check check (kind in ('issue', 'change'))`.execute(db);
}
