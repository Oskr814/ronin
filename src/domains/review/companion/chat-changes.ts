import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { MAX_CHANGE_REQUEST, toldChanges } from './changes-store.js';

// The changes asked in the chat with ronin (#1079), in Cambiar: in the same
// `pr_changes` as the companion's, with the message that asked for each.
// Its session's process makes them; the companion never takes one
// (claimNextChange, requeueChanges), but sends, discards or keeps them
// apart with the rest.

// One being made in its session's turn.
export async function startChatChange(
  db: Db,
  asked: { repo: string; pr: number; headSha: string; request: string; by: string; conversation: string; n: number },
): Promise<string> {
  const row = await db
    .insertInto('pr_changes')
    .values({
      repo: asked.repo,
      pr: asked.pr,
      head_sha: asked.headSha,
      path: null,
      line_from: null,
      line_to: null,
      request: asked.request.slice(0, MAX_CHANGE_REQUEST),
      status: 'working',
      asked_by: asked.by,
      conversation_id: asked.conversation,
      message_n: asked.n,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  toldChanges(db, asked.repo, asked.pr);

  return String(row.id);
}

// What a chat's session left half made when its process went.
export async function failChatChanges(db: Db, conversation: string, by: string, why: string): Promise<void> {
  const rows = await db
    .updateTable('pr_changes')
    .set({ status: 'failed', error: why.slice(0, 300), done_at: sql<string>`now()` })
    .where('conversation_id', '=', conversation)
    .where('asked_by', '=', by)
    .where('status', 'in', ['pending', 'working'])
    .returning(['repo', 'pr'])
    .execute();
  for (const row of rows) toldChanges(db, row.repo, row.pr);
}

// The change being made on the PR now, and who asked for it: in the chat, or of its companion.
export async function changeUnderWay(db: Db, repo: string, pr: number): Promise<{ by: string; chat: boolean } | null> {
  const row = await db
    .selectFrom('pr_changes')
    .select(['asked_by', 'conversation_id'])
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .where('status', '=', 'working')
    .orderBy('asked_at', 'desc')
    .limit(1)
    .executeTakeFirst();

  return row ? { by: row.asked_by, chat: row.conversation_id !== null } : null;
}
