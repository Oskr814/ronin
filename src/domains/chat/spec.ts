import type { Db } from '@platform/db/db.js';
import { branchIdOf } from '@domains/model/stack.js';
import type { Conversation } from './types.js';

// The spec of an issue while it goes on (#1121): its conversation is the
// issue's, so the issue's chat agent reads what was said in it. Once merged,
// the spec is a file of the repository, and the agent reads it there.
//
// It reads the spec's tables itself: the spec domain imports chat (#1086),
// so chat can't import it (#825).

// Who ronin is in a spec's messages (spec/constants.ts).
const RONIN = 'ronin';

interface SaidMessage {
  author: string;
  text: string;
  status: string;
  createdAt: string;
  endedAt: string | null;
}

const iso = (at: Date | string | null) => (at === null ? null : new Date(at).toISOString());

// The messages of the issue's spec that isn't closed, in order; null without one.
async function openSpecMessages(db: Db, repo: string, issue: string): Promise<SaidMessage[] | null> {
  const session = await db
    .selectFrom('spec_sessions')
    .select('id')
    .where('repo', '=', repo)
    .where('issue', '=', issue)
    .where('status', '<>', 'closed')
    .executeTakeFirst();
  if (!session) return null;

  const rows = await db
    .selectFrom('spec_messages')
    .select(['author', 'text', 'status', 'created_at', 'ended_at'])
    .where('session_id', '=', session.id)
    .orderBy('n')
    .execute();

  return rows.map((r) => ({ author: r.author, text: r.text, status: r.status, createdAt: iso(r.created_at)!, endedAt: iso(r.ended_at) }));
}

// How much of it goes in one turn: the last of it.
export const MAX_SPEC = 20_000;

// The spec session's issue, as it names it, for the item of a conversation.
function specIssueOf(item: string, repo: string): string | null {
  const hash = item.lastIndexOf('#');
  if (hash >= 0) return item.slice(0, hash).toLowerCase() === repo.toLowerCase() ? item.slice(hash + 1) : null;

  return branchIdOf(item.slice(item.indexOf('/') + 1));
}

// When it was said: a person's when they sent it; ronin's when it ended.
const saidAt = (m: SaidMessage) => (m.author === RONIN ? m.endedAt : (m.endedAt ?? m.createdAt));

// What was said in the issue's open spec since `since` (all of it, with
// null), the last of it if it's long; null when there's no spec or nothing new.
export async function specTalk(db: Db, conversation: Pick<Conversation, 'id' | 'repo'>, since: string | null): Promise<string | null> {
  if (!conversation.repo) return null;
  const items = await db
    .selectFrom('conversation_items')
    .select('item')
    .where('conversation_id', '=', conversation.id)
    .where('kind', '=', 'issue')
    .orderBy('created_at')
    .execute();
  const issue = items.map((r) => specIssueOf(r.item, conversation.repo!)).find((i) => i !== null);
  const messages = issue ? await openSpecMessages(db, conversation.repo, issue) : null;
  if (!messages) return null;

  const lines = messages.flatMap((m) => {
    const at = saidAt(m);
    if (!m.text || m.status === 'working' || !at || (since !== null && at <= since)) return [];

    return [`${m.author === RONIN ? 'ronin' : m.author}:\n${m.text}`];
  });

  return lastOf(lines);
}

// The last lines that fit in MAX_SPEC, saying that the rest is left out.
function lastOf(lines: string[]): string | null {
  const kept: string[] = [];
  let size = 0;
  for (const line of [...lines].reverse()) {
    size += line.length;
    if (size > MAX_SPEC && kept.length) break;
    kept.unshift(line.length > MAX_SPEC ? `${line.slice(0, MAX_SPEC)}\n[…recortado]` : line);
  }
  if (!kept.length) return null;

  return [...(kept.length < lines.length ? ['[…lo anterior se omite]'] : []), ...kept].join('\n\n---\n\n');
}
