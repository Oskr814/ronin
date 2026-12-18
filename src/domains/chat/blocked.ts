import type { Db } from '@platform/db/db.js';
import { BLOCK_LABELED, GITHUB_KEY } from '@domains/model/keys.js';
import { workByKey } from '@domains/model/tracker-work.js';
import type { Conversation } from './types.js';

// Whether the work a conversation is about waits on a person (#1085), as its
// agent reads it before each turn: the model's open block, the one ronin
// escalates or a person puts (BLOCK_LABELED), with why and since when. The
// PR's and the epic's conversation are its issue's (place.ts): they read it too.

export interface ChatBlock {
  // The issue, as the conversation names it: owner/repo#118, or <workspace>/ENG-12.
  item: string;
  // The kind of block (notifier.ts's BlockCause): needs_info, empty_checklist, …
  cause: string | null;
  // Its sentence, as the dashboard shows it; null when ronin didn't keep one.
  why: string | null;
  since: string;
}

// The key a work has in the model: a GitHub issue's, or another tracker's after its workspace.
const keyOf = (item: string) => (GITHUB_KEY.test(item) ? item : item.slice(item.indexOf('/') + 1));

export async function blockOf(db: Db, conversation: Pick<Conversation, 'id' | 'repo'>): Promise<ChatBlock | null> {
  if (conversation.repo === null) return null;

  const items = await db
    .selectFrom('conversation_items')
    .select('item')
    .where('conversation_id', '=', conversation.id)
    .where('kind', '=', 'issue')
    .orderBy('created_at')
    .execute();
  for (const { item } of items) {
    const work = await workByKey(db, conversation.repo, keyOf(item));
    if (!work) continue;
    const block = await db
      .selectFrom('blocks')
      .select(['cause', 'detail', 'created_at'])
      .where('entity_type', '=', 'work')
      .where('entity_id', '=', work.id)
      .where('reason', '=', BLOCK_LABELED)
      .where('resolved_at', 'is', null)
      .executeTakeFirst();
    if (block) return { item, cause: block.cause, why: block.detail, since: block.created_at.toISOString() };
  }

  return null;
}
