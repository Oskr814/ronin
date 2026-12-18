import { describe, expect, it } from 'vitest';
import { TEST_DATABASE_URL } from '@platform/db/testing.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import type { Db } from '@platform/db/db.js';
import { addMessage, createSession, RONIN, updateSession, type SpecSession } from '@domains/spec/store.js';
import { newSession } from '@domains/spec/__tests__/conversation-helpers.js';
import { MAX_SPEC, specTalk } from '../spec.js';
import { newConversation } from './helpers.js';
import type { Conversation } from '../types.js';

// What the issue's chat agent reads of its spec while it goes on (#1121):
// its conversation is the issue's. On a real database; an invented spec.

// The spec of the conversation's issue.
async function specOf(db: Db, conversation: Conversation): Promise<SpecSession> {
  const item = conversation.items[0]!;
  const number = Number(item.slice(item.lastIndexOf('#') + 1));

  return createSession(db, newSession({ issue: String(number), issueNumber: number, issueKey: item, item }));
}

// A message of the spec, said at `at`.
async function saysInSpec(db: Db, session: SpecSession, author: string, text: string, at: string): Promise<void> {
  const n = await addMessage(db, session, { author, text, status: author === RONIN ? 'done' : 'queued' });
  await db
    .updateTable('spec_messages')
    .set({ created_at: at, ended_at: author === RONIN ? at : null })
    .where('session_id', '=', session.id)
    .where('n', '=', n)
    .execute();
}

describe.skipIf(!TEST_DATABASE_URL)("the issue's spec, for the chat's agent", () => {
  const db = useTestDb(['conversations', 'spec_sessions']);

  it('is all that was said in it, who said it, without an answer still being written', async () => {
    // Arrange
    const conversation = await newConversation(db());
    const session = await specOf(db(), conversation);
    await saysInSpec(db(), session, 'persona', 'El descuento se suma al cupón.', '2026-12-10T09:00:00Z');
    await saysInSpec(db(), session, RONIN, 'Lo anoto en el spec.', '2026-12-10T09:01:00Z');
    await addMessage(db(), session, { author: RONIN, text: 'Escribiendo', status: 'working' });

    // Act
    const talk = await specTalk(db(), conversation, null);

    // Assert
    expect(talk).toBe('persona:\nEl descuento se suma al cupón.\n\n---\n\nronin:\nLo anoto en el spec.');
  });

  it('is only what was said since the last turn', async () => {
    // Arrange
    const conversation = await newConversation(db());
    const session = await specOf(db(), conversation);
    await saysInSpec(db(), session, 'persona', 'Antes', '2026-12-10T09:00:00Z');
    await saysInSpec(db(), session, 'persona', 'Después', '2026-12-10T10:00:00Z');

    // Act
    const talk = await specTalk(db(), conversation, '2026-12-10T09:30:00.000Z');
    const none = await specTalk(db(), conversation, '2026-12-10T11:00:00.000Z');

    // Assert
    expect(talk).toBe('persona:\nDespués');
    expect(none).toBeNull();
  });

  it('is the last of it when it is long, saying the rest is left out', async () => {
    // Arrange
    const conversation = await newConversation(db());
    const session = await specOf(db(), conversation);
    const long = 'a'.repeat(MAX_SPEC - 100);
    await saysInSpec(db(), session, 'persona', long, '2026-12-10T09:00:00Z');
    await saysInSpec(db(), session, 'persona', 'Lo último', '2026-12-10T10:00:00Z');
    await saysInSpec(db(), session, 'persona', long, '2026-12-10T11:00:00Z');

    // Act
    const talk = await specTalk(db(), conversation, null);

    // Assert
    expect(talk).toBe(`[…lo anterior se omite]\n\n---\n\npersona:\nLo último\n\n---\n\npersona:\n${long}`);
  });

  it('is nothing once the spec is closed, or without one', async () => {
    // Arrange
    const closed = await newConversation(db());
    const session = await specOf(db(), closed);
    await saysInSpec(db(), session, 'persona', 'El descuento se suma al cupón.', '2026-12-10T09:00:00Z');
    await updateSession(db(), session.id, { status: 'closed' });
    const without = await newConversation(db());

    // Act
    const talks = [await specTalk(db(), closed, null), await specTalk(db(), without, null)];

    // Assert
    expect(talks).toEqual([null, null]);
  });
});
