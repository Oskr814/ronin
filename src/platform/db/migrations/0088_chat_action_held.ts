import { sql, type Kysely } from 'kysely';

// An answer to a comment that waits for the changes of its conversation to
// be sent (#1080): `held`, until they're sent (it goes out with the commit)
// or discarded (cancelled).
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table chat_actions drop constraint chat_actions_status_check`.execute(db);
  await sql`alter table chat_actions add constraint chat_actions_status_check
    check (status in ('asking', 'refused', 'running', 'pending', 'held', 'done', 'failed', 'cancelled', 'replaced', 'stale'))`.execute(db);
  await sql`create index chat_actions_held on chat_actions (repo) where status = 'held'`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop index chat_actions_held`.execute(db);
  await sql`update chat_actions set status = 'cancelled' where status = 'held'`.execute(db);
  await sql`alter table chat_actions drop constraint chat_actions_status_check`.execute(db);
  await sql`alter table chat_actions add constraint chat_actions_status_check
    check (status in ('asking', 'refused', 'running', 'pending', 'done', 'failed', 'cancelled', 'replaced', 'stale'))`.execute(db);
}
