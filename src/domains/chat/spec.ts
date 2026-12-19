import type { Db } from '@platform/db/db.js';
import { branchIdOf } from '@domains/model/stack.js';
import { saidSince, type Said } from './said.js';
import type { Conversation } from './types.js';

// The spec of an issue while it goes on (#1121): its conversation is the
// issue's, so the issue's chat agent reads what was said in it, and what was
// changed live in its prototypes (#931). Once merged, the spec is a file of
// the repository, and the agent reads it there.
//
// It reads the spec's tables itself: the spec domain imports chat (#1086),
// so chat can't import it (#825).

// Who ronin is in a spec's messages (spec/constants.ts).
const RONIN = 'ronin';

const iso = (at: Date | string) => new Date(at).toISOString();

// The issue's spec that isn't closed.
async function openSpecOf(db: Db, repo: string, issue: string): Promise<string | null> {
  const session = await db
    .selectFrom('spec_sessions')
    .select('id')
    .where('repo', '=', repo)
    .where('issue', '=', issue)
    .where('status', '<>', 'closed')
    .executeTakeFirst();

  return session?.id ?? null;
}

// The spec session's issue, as it names it, for the item of a conversation.
export function specIssueOf(item: string, repo: string): string | null {
  const hash = item.lastIndexOf('#');
  if (hash >= 0) return item.slice(0, hash).toLowerCase() === repo.toLowerCase() ? item.slice(hash + 1) : null;

  return branchIdOf(item.slice(item.indexOf('/') + 1));
}

// The spec's messages, without an answer still being written.
export async function saidInSpec(db: Db, session: string): Promise<Said[]> {
  const rows = await db
    .selectFrom('spec_messages')
    .select(['author', 'text', 'created_at', 'ended_at'])
    .where('session_id', '=', session)
    .where('status', '<>', 'working')
    .where('text', '<>', '')
    .orderBy('n')
    .execute();

  // ronin's without an end isn't there to read yet.
  return rows
    .filter((r) => r.author !== RONIN || r.ended_at !== null)
    .map((r) => ({ at: iso(r.created_at), heard: iso(r.ended_at ?? r.created_at), who: r.author, text: r.text }));
}

// The changes asked live to the spec's prototypes (#931) that ended, each with what ronin answered.
export async function saidToPrototypes(db: Db, session: string): Promise<Said[]> {
  const rows = await db
    .selectFrom('spec_prototype_asks')
    .select(['n', 'author', 'text', 'status', 'reply', 'version', 'created_at', 'ended_at'])
    .where('session_id', '=', session)
    .where('status', 'in', ['done', 'failed'])
    .orderBy('id')
    .execute();

  return rows.flatMap((r) => {
    const at = iso(r.created_at);
    const heard = iso(r.ended_at ?? r.created_at);
    const where = `prototipo ${r.n}${r.version !== null ? `, versión ${r.version}` : ''}`;

    return [
      { at, heard, who: `${r.author} (en «Ajustar en vivo», prototipo ${r.n})`, text: r.text },
      { at, heard, who: `ronin (${where})`, text: r.reply || (r.status === 'done' ? 'Listo.' : 'No salió.') },
    ];
  });
}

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
  const session = issue ? await openSpecOf(db, conversation.repo, issue) : null;
  if (!session) return null;

  const [messages, asks] = await Promise.all([saidInSpec(db, session), saidToPrototypes(db, session)]);

  return saidSince([...messages, ...asks], since);
}
