import { describe, expect, it } from 'vitest';
import { TEST_DATABASE_URL } from '@platform/db/testing.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import { addMessage as addChatMessage, openConversation } from '@domains/chat/store.js';
import { addAsk, finishAsk } from '../prototype-asks.js';
import { addMessage, createSession } from '../store.js';
import { chatTalk, wholeTalk } from '../talk.js';
import { newSession, REPO } from './conversation-helpers.js';

// What the agents of a spec's process read of the issue's conversation, one
// for the chat, the spec and its prototypes. On a real database; invented data.

describe.skipIf(!TEST_DATABASE_URL)("the issue's conversation, for the spec's agents", () => {
  const db = useTestDb(['conversations', 'spec_sessions']);

  async function started() {
    const session = await createSession(db(), newSession());
    const conversation = await openConversation(db(), REPO, { item: session.item, kind: 'issue', related: [] });

    return { session, conversation };
  }

  it("is, for the spec's, what was said in the chat, saying what was asked for from a preview, without what only one person sees", async () => {
    // Arrange
    const { session, conversation } = await started();
    await addChatMessage(db(), conversation, {
      kind: 'person',
      author: 'ana-dev',
      text: 'El botón más grande',
      status: 'done',
      refs: [{ kind: 'preview', page: '/pedidos', element: { label: '‹button› «Pagar»' } }],
    });
    await addChatMessage(db(), conversation, { kind: 'ronin', text: 'Ahora mide 44 px.', status: 'done', replyTo: 1 });
    await addChatMessage(db(), conversation, { kind: 'ronin', text: 'Escribiendo', status: 'working', replyTo: 1 });
    await addChatMessage(db(), conversation, { kind: 'ronin', text: 'Solo para luis', status: 'done', visibleTo: 'luis-qa' });
    await addMessage(db(), session, { author: 'ana-dev', text: 'Agrega el total', status: 'done' });

    // Act
    const talk = await chatTalk(db(), session, null);
    const later = await chatTalk(db(), session, new Date(Date.now() + 60_000).toISOString());

    // Assert
    expect(talk).toBe('ana-dev (desde la preview, en /pedidos, sobre ‹button› «Pagar»):\nEl botón más grande\n\n---\n\nronin:\nAhora mide 44 px.');
    expect(later).toBeNull();
  });

  it("is, for the prototypes', all of it, with the changes it made only when its process is new", async () => {
    // Arrange
    const { session, conversation } = await started();
    const before = new Date(Date.now() - 60_000).toISOString();
    await addChatMessage(db(), conversation, { kind: 'person', author: 'luis-qa', text: 'En el chat', status: 'done' });
    await addMessage(db(), session, { author: 'ana-dev', text: 'En el spec', status: 'done' });
    const ask = await addAsk(db(), session, { n: 1, author: 'ana-dev', text: 'En azul', pick: null });
    await finishAsk(db(), session, ask, { status: 'done', reply: 'Va en azul.', version: 2 });

    // Act
    const all = await wholeTalk(db(), session, null);
    const since = await wholeTalk(db(), session, before);

    // Assert
    expect(all?.split('\n\n---\n\n')).toEqual([
      'luis-qa:\nEn el chat',
      'ana-dev:\nEn el spec',
      'ana-dev (en «Ajustar en vivo», prototipo 1):\nEn azul',
      'ronin (prototipo 1, versión 2):\nVa en azul.',
    ]);
    expect(since?.split('\n\n---\n\n')).toEqual(['luis-qa:\nEn el chat', 'ana-dev:\nEn el spec']);
  });

  it('is nothing while nobody wrote', async () => {
    // Arrange
    const session = await createSession(db(), newSession());

    // Act
    const talks = [await chatTalk(db(), session, null), await wholeTalk(db(), session, null)];

    // Assert
    expect(talks).toEqual([null, null]);
  });
});
