import { describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL } from '@platform/db/testing.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import { addMessage as addChatMessage, openConversation } from '@domains/chat/store.js';
import { addAsk, finishAsk } from '@domains/spec/prototype-asks.js';
import { addMessage, createSession, type SpecSession } from '@domains/spec/store.js';
import { talkOf } from '../chat/view.js';
import { joined, MAX_JOINED } from './thread.js';

// The one conversation of an issue, its spec and its prototypes, as a chat
// over a preview shows it. On a real database; invented data.

const REPO = 'northwind/shoppingcart';

const specOf = (db: Db, n: number): Promise<SpecSession> =>
  createSession(db, {
    repo: REPO,
    issue: String(n),
    issueNumber: n,
    issueKey: `${REPO}#${n}`,
    workId: null,
    item: `${REPO}#${n}`,
    appName: null,
    requestedBy: 'ana-dev',
    branch: `ronin/${n}/spec`,
    specDir: 'docs/ronin/specs/2026-12-01-lista',
  });

describe.skipIf(!TEST_DATABASE_URL)("an issue's conversation over a preview", () => {
  const db = useTestDb(['conversations', 'spec_sessions']);

  it('has what was said in the chat, in the spec and to its prototypes, in order, each answer after its message', async () => {
    // Arrange
    const session = await specOf(db(), 14);
    const conversation = await openConversation(db(), REPO, { item: session.item, kind: 'issue', related: [] });
    await addChatMessage(db(), conversation, { kind: 'person', author: 'luis-qa', text: 'En el chat', status: 'done' });
    await addMessage(db(), session, { author: 'ana-dev', text: '', status: 'done' });
    await addMessage(db(), session, { author: 'ana-dev', text: 'En el spec', status: 'done' });
    const first = await addAsk(db(), session, { n: 1, author: 'ana-dev', text: 'En azul', pick: null });
    const second = await addAsk(db(), session, { n: 1, author: 'ana-dev', text: 'Más grande', pick: null });
    await finishAsk(db(), session, first, { status: 'done', reply: 'Va en azul.', version: 2 });
    await finishAsk(db(), session, second, { status: 'failed', reply: 'No salió: se cortó.', version: null });
    await addAsk(db(), session, { n: 2, author: 'luis-qa', text: 'Otro título', pick: null });

    // Act
    const talk = await joined(db(), await talkOf(db(), conversation, 'ana-dev'), session);

    // Assert
    expect(talk.messages.map((m) => [m.author, m.text, m.status, m.note])).toEqual([
      ['luis-qa', 'En el chat', 'done', undefined],
      ['ana-dev', 'En el spec', 'done', undefined],
      ['ana-dev', 'En azul', 'done', undefined],
      ['ronin', 'Va en azul.', 'done', 'Prototipo 1 · v2'],
      ['ana-dev', 'Más grande', 'done', undefined],
      ['ronin', 'No salió: se cortó.', 'failed', undefined],
      ['luis-qa', 'Otro título', 'queued', undefined],
    ]);
    expect(new Set(talk.messages.map((m) => m.id)).size).toBe(7);
    expect(talk.more).toBe(false);
  });

  it('leaves out the line an older version kept for the changes asked live, and shows those changes', async () => {
    // Arrange
    const session = await specOf(db(), 15);
    const ask = await addAsk(db(), session, { n: 1, author: 'ana-dev', text: 'En azul', pick: null });
    await finishAsk(db(), session, ask, { status: 'done', reply: 'Va en azul.', version: 2 });
    const mark = 'ana-dev ajustó en vivo el prototipo 1 (v2): «En azul». ronin lo lleva al spec con el próximo mensaje.';
    await addMessage(db(), session, { author: 'ronin', text: mark, status: 'notice' });
    await addMessage(db(), session, { author: 'ronin', text: 'ana-dev detuvo la respuesta.', status: 'notice' });

    // Act
    const talk = await joined(db(), await talkOf(db(), null, 'ana-dev'), session);

    // Assert
    expect(talk.messages.map((m) => m.text)).toEqual(['En azul', 'Va en azul.', 'ana-dev detuvo la respuesta.']);
  });

  it('is the last of it when it is long, and says there is more', async () => {
    // Arrange
    const session = await specOf(db(), 16);
    for (let i = 1; i <= MAX_JOINED + 1; i++) await addMessage(db(), session, { author: 'ana-dev', text: `Mensaje ${i}`, status: 'done' });

    // Act
    const talk = await joined(db(), await talkOf(db(), null, 'ana-dev'), session);

    // Assert
    expect(talk.messages).toHaveLength(MAX_JOINED);
    expect(talk.messages[0]!.text).toBe('Mensaje 2');
    expect(talk.more).toBe(true);
  });
});
