import type { Db } from '@platform/db/db.js';
import { addMessage, getSession, listMessages } from './store.js';
import { MAX_HISTORY } from './turn.js';
import type { Conversation } from './types.js';

// Another agent connection in the middle of a conversation (#1302). The
// session goes on when the same CLI runs it with a model of Anthropic's:
// Claude's session is a file in the conversation's own folder, whatever
// account or gateway it runs with. Otherwise, the new agent gets what was
// said (historyOf), and starts without its cache.

// `from`: what made the session (`agent` of the session: the kind, and
// `kind:connection` when it isn't the workspace's default). `provider`: who
// serves the model it goes on with; none, the agent's own.
export function keepsSession(from: string | null, to: { kind: string; provider?: string | null }): boolean {
  const kind = from?.split(':')[0];

  return kind === 'claude' && to.kind === 'claude' && (!to.provider || to.provider === 'anthropic');
}

// What a new context costs in tokens, about: the history it's handed (the
// last messages, up to MAX_HISTORY characters), at four characters a token.
const HANDED = 60;

export async function handoverTokens(db: Db, conversationId: string, login: string): Promise<number> {
  const session = await getSession(db, conversationId, login);
  const { messages } = await listMessages(db, conversationId, login, { after: session?.contextFrom ?? 0, limit: HANDED });
  const chars = messages.filter((m) => m.kind !== 'system').reduce((sum, m) => sum + m.text.length, 0);

  return Math.ceil(Math.min(chars, MAX_HISTORY) / 4);
}

const thousands = (tokens: number) => (tokens < 1000 ? 'menos de mil tokens' : `unos ${Math.round(tokens / 1000)} mil tokens`);

// Only to them, where it happened: the session is theirs.
export async function switchLine(db: Db, conversation: Conversation, login: string, name: string, keeps: boolean, tokens: number): Promise<void> {
  const how = keeps ? 'sigue la misma sesión.' : `recibe lo que se dijo en la conversación, ${thousands(tokens)}.`;
  await addMessage(db, conversation, {
    kind: 'system',
    sessionLogin: login,
    text: `Ahora con ${name}: ${how}`,
    status: 'notice',
    event: { code: 'agent' },
    visibleTo: login,
  });
}
