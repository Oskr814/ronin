import type { Db } from '@platform/db/db.js';
import type { TurnResult } from '@platform/integrations/contract/agent.js';
import { addMessage, updateMessage } from './store.js';
import type { ChatMessage, Conversation } from './types.js';

// What a person asks of their own session of ronin (#1079), done by its
// process between two turns (conversation.ts), and said in a line only
// they see, after their request:
//   compact  the agent goes on with a summary of what came before
//   clear    a new context: the next turn starts with what the item says,
//            and what was said up to the line isn't told again

export const COMPACTED = 'Compactado: ronin sigue con un resumen de lo anterior.';
export const NOTHING_TO_COMPACT = 'No hay nada que compactar: ronin todavía no tiene contexto en esta sesión.';
export const CLEARED = 'Contexto nuevo: ronin sigue sin lo que se habló hasta aquí, con lo que dicen el issue y su cambio.';

export interface CommandHost {
  db: Db;
  conversation: Conversation;
  login: string;
  // Whether the agent has a context of its own.
  knows: boolean;
  compact(): Promise<TurnResult>;
  // A new context, which starts after message `n`.
  forget(n: number): Promise<void>;
}

export async function runCommand(host: CommandHost, m: ChatMessage): Promise<void> {
  if (m.skill === 'clear') await clear(host, m);
  else await compact(host, m);

  await updateMessage(host.db, host.conversation, m.n, { status: 'done' });
}

const line = (host: CommandHost, m: ChatMessage, text: string, code: string) =>
  addMessage(host.db, host.conversation, {
    kind: 'system',
    sessionLogin: host.login,
    replyTo: m.n,
    text,
    status: 'notice',
    event: { code },
    visibleTo: host.login,
  });

async function clear(host: CommandHost, m: ChatMessage): Promise<void> {
  const { n } = await line(host, m, CLEARED, 'clear');
  await host.forget(n);
}

// While it compacts, an answer under way that only they see, which Detener stops.
async function compact(host: CommandHost, m: ChatMessage): Promise<void> {
  if (!host.knows) {
    await line(host, m, NOTHING_TO_COMPACT, 'compact');

    return;
  }

  const { db, conversation, login } = host;
  const { n } = await addMessage(db, conversation, { kind: 'ronin', sessionLogin: login, replyTo: m.n, text: '', status: 'working', visibleTo: login });
  const result = await host.compact();
  const text = result.ok
    ? COMPACTED
    : result.interrupted
      ? 'Se detuvo antes de compactar.'
      : `No se pudo compactar: ${result.reply || 'el agente no respondió'}.`;

  await updateMessage(db, conversation, n, { text, status: 'notice' });
}
