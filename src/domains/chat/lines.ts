import type { Db } from '@platform/db/db.js';
import { addMessage, getSession, takeQueued, updateMessage, updateSession } from './store.js';
import type { Conversation } from './types.js';

// The lines a conversation says itself (#1079): why a session's answer
// waits, that it was stopped, that its context is a new one.

export const quotaText = (until: string) => `Sin cuota del agente: el mensaje espera y ronin responde ${until}.`;
export const FULL_TEXT = 'Ya está abierto el máximo de conversaciones con ronin: el mensaje espera su turno.';

// The session waits: the box says why while it does, and the conversation
// once, to the whole team.
export async function waitFor(db: Db, conversation: Conversation, login: string, text: string): Promise<void> {
  if ((await getSession(db, conversation.id, login))?.waiting?.text === text) return;

  await updateSession(db, conversation, login, { waiting: { text } });
  await addMessage(db, conversation, { kind: 'system', sessionLogin: login, text, status: 'notice', event: { code: 'waiting' } });
}

export async function stopWaiting(db: Db, conversation: Conversation, login: string): Promise<void> {
  if ((await getSession(db, conversation.id, login))?.waiting) await updateSession(db, conversation, login, { waiting: null });
}

export const stoppedText = (login: string) => `${login} detuvo la respuesta.`;

export async function stoppedLine(db: Db, conversation: Conversation, login: string): Promise<void> {
  await addMessage(db, conversation, {
    kind: 'system',
    sessionLogin: login,
    text: stoppedText(login),
    status: 'notice',
    event: { code: 'stopped' },
  });
}

// Only to them: it's their session's.
export async function freshLine(db: Db, conversation: Conversation, login: string): Promise<void> {
  await addMessage(db, conversation, {
    kind: 'system',
    sessionLogin: login,
    text: 'Contexto nuevo: ronin sigue con un resumen de lo anterior.',
    status: 'notice',
    event: { code: 'fresh' },
    visibleTo: login,
  });
}

// A turn in Cambiar that can't change the branch (#1079): the answer says why.
export async function changeRefused(db: Db, conversation: Conversation, login: string, replyTo: number, why: string): Promise<void> {
  const text = `No se pudo cambiar la rama: ${why}. Para preguntar sin cambiar nada, elige Preguntar.`;
  await addMessage(db, conversation, { kind: 'ronin', sessionLogin: login, replyTo, text, status: 'failed' });
}

// What's said to whoever asked when there was no answer.
export const failedText = (why: string) => `No se pudo responder: ${why}. Vuelve a escribir el mensaje para intentarlo de nuevo.`;

// A session that can't answer at all (its checkout, its repo): its messages
// get that for an answer, and it's idle for the next one.
export async function refuse(db: Db, conversation: Conversation, login: string, why: string): Promise<void> {
  const taken = await takeQueued(db, conversation.id, login, { retake: true });
  if (taken.length) {
    await addMessage(db, conversation, { kind: 'ronin', sessionLogin: login, replyTo: taken.at(-1)!.n, text: failedText(why), status: 'failed' });
    for (const m of taken) await updateMessage(db, conversation, m.n, { status: 'done' });
  }

  await updateSession(db, conversation, login, { status: 'idle', pid: null, waiting: null, error: why });
}
