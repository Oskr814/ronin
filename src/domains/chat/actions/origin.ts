import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';

// Where an issue the chat created comes from (#1146): the conversation of
// the workspace whose card «Crear» made it. A conversation is its person's
// (#1078), so only they get it: to anyone else the issue says nothing.
// An item's chat says it in the issue itself («Sale de #27», #1086).

export interface ChatOrigin {
  conversation: string;
  title: string | null;
}

// `item`: the dashboard's id, as the card's result keeps it (owner/repo#41,
// <workspace>/ENG-12). A card that failed keeps what it made too (#959).
export async function chatOriginOf(db: Db, item: string, login: string): Promise<ChatOrigin | null> {
  const row = await db
    .selectFrom('chat_actions as a')
    .innerJoin('conversations as c', 'c.id', 'a.conversation_id')
    .select(['c.id', 'c.title'])
    .where('a.action', '=', 'new-issue')
    .where('c.kind', '=', 'workspace')
    .where('c.owner', '=', login)
    .where(sql<boolean>`a.result -> 'created' @> ${JSON.stringify([{ id: item }])}::jsonb`)
    .orderBy('a.created_at')
    .limit(1)
    .executeTakeFirst();

  return row ? { conversation: row.id, title: row.title } : null;
}
