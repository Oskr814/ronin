import type { Kysely } from 'kysely';

// What the page offered who wrote a message of the chat (#1081, 3.3), as
// the API read it when they sent it: each action's id and the item it acts
// on (a PR's, also in a conversation opened from its issue). The session's
// process can't read the page's list: it lets its agent ask for these.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('conversation_messages').addColumn('offered', 'jsonb').execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('conversation_messages').dropColumn('offered').execute();
}
