import type { Kysely } from 'kysely';

// Aprobar el spec and Detener from the spec's conversation while it goes on
// (#1086): its session asks with `ronin-act`, as the chat's does (#1081).
// What the page offered who wrote each message, as the API read it then;
// and, on the card, the spec and ronin's answer that asked for it, for the
// issue's conversation to draw it among the spec's messages.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('spec_messages').addColumn('offered', 'jsonb').execute();
  await db.schema
    .alterTable('chat_actions')
    .addColumn('spec_session_id', 'text', (c) => c.references('spec_sessions.id').onDelete('set null'))
    .addColumn('spec_message_n', 'integer')
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('chat_actions').dropColumn('spec_message_n').dropColumn('spec_session_id').execute();
  await db.schema.alterTable('spec_messages').dropColumn('offered').execute();
}
