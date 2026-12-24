import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { dropAttachments } from './attachments.js';
import { changed } from './store-conversations.js';
import { toMessage } from './store-messages.js';
import type { Conversation } from './types.js';

// A message just sent waits a moment before ronin reads it (#1356), and
// whoever wrote it can take it back meanwhile.

// How long, at most, until ronin may read one of `login` that waits; null when none does.
export async function heldFor(db: Db, conversationId: string, login: string): Promise<number | null> {
  const { ms } = await db
    .selectFrom('conversation_messages')
    .select(sql<number | null>`ceil(extract(epoch from min(held_until) - now()) * 1000)::integer`.as('ms'))
    .where('conversation_id', '=', conversationId)
    .where('session_login', '=', login)
    .where('status', '=', 'queued')
    .where('held_until', '>', sql<Date>`now()`)
    .executeTakeFirstOrThrow();

  return ms;
}

// Out of the conversation, as if it had never been sent. False when ronin
// already took it: both are one statement on its row, so only one happens.
export async function withdrawMessage(db: Db, conversation: Conversation, login: string, n: number): Promise<boolean> {
  const gone = await db.transaction().execute(async (trx) => {
    const row = await trx
      .deleteFrom('conversation_messages')
      .where('conversation_id', '=', conversation.id)
      .where('n', '=', n)
      .where('kind', '=', 'person')
      .where('author', '=', login)
      .where('status', '=', 'queued')
      .where('held_until', 'is not', null)
      .returningAll()
      .executeTakeFirst();
    if (!row) return null;

    // The next message may take its number: who had read this one hasn't read that.
    await trx
      .updateTable('conversation_sessions')
      .set({ read_n: n - 1 })
      .where('conversation_id', '=', conversation.id)
      .where('read_n', '>=', n)
      .execute();
    // It named the conversation it started: the next one does.
    await trx
      .updateTable('conversations')
      .set({ title: null })
      .where('id', '=', conversation.id)
      .where('kind', '=', 'workspace')
      .where((eb) => eb.not(eb.exists(eb.selectFrom('conversation_messages').select('n').where('conversation_id', '=', conversation.id))))
      .execute();

    return toMessage(row);
  });
  if (!gone) return false;

  await dropAttachments(gone.attachments);
  changed(db, conversation);

  return true;
}
