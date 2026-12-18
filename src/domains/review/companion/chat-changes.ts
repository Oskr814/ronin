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

// The changes of a conversation on the PR not sent yet: being made, or made and waiting (#1080).
export async function unsentChatChanges(db: Db, conversation: string, repo: string, pr: number): Promise<string[]> {
  const rows = await db
    .selectFrom('pr_changes')
    .select('id')
    .where('conversation_id', '=', conversation)
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .where('status', 'in', ['pending', 'working', 'done', 'kept'])
    .execute();

  return rows.map((row) => String(row.id));
}

// Where those changes went: still waiting, sent with the PR's head that
// was pushed, or not sent (discarded, undone, failed, or left with nothing).
export type ChangesFate = { state: 'waiting' } | { state: 'sent'; sha: string } | { state: 'dropped' };

const WAITING = new Set(['pending', 'working', 'done', 'kept']);

export async function fateOfChanges(db: Db, ids: string[], repo: string, pr: number, since: string): Promise<ChangesFate> {
  const rows = ids.length ? await db.selectFrom('pr_changes').select('status').where('id', 'in', ids).execute() : [];
  if (rows.some((row) => WAITING.has(row.status))) return { state: 'waiting' };
  if (!rows.some((row) => row.status === 'sent')) return { state: 'dropped' };

  // The send that took them: after the answer was held. Its sha is stored
  // after the rows go `sent`; till then, it still waits.
  const sent = await db
    .selectFrom('pr_change_actions')
    .select('result')
    .where('repo', '=', repo)
    .where('pr', '=', pr)
    .where('action', '=', 'send')
    .where('status', '=', 'done')
    .where('result', 'is not', null)
    .where('done_at', '>=', new Date(since))
    .orderBy('done_at', 'desc')
    .limit(1)
    .executeTakeFirst();

  return sent?.result ? { state: 'sent', sha: sent.result } : { state: 'waiting' };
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
