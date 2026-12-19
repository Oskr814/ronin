import { describe, expect, it } from 'vitest';
import { TEST_DATABASE_URL } from '@platform/db/testing.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import type { Db } from '@platform/db/db.js';
import { MAX_SAID } from '../said.js';
import { specTalk } from '../spec.js';
import { newConversation } from './helpers.js';
import type { Conversation } from '../types.js';

// What the issue's chat agent reads of its spec while it goes on (#1121):
// its conversation is the issue's. On a real database; an invented spec.

const RONIN = 'ronin';

// The spec of the conversation's issue, as the spec domain writes it: its id.
async function specOf(db: Db, conversation: Conversation): Promise<string> {
  const item = conversation.items[0]!;
  const issue = item.slice(item.lastIndexOf('#') + 1);
  const id = `spec-${conversation.id.slice(0, 8)}`;
  await db
    .insertInto('spec_sessions')
    .values({
      id,
      repo: conversation.repo!,
      issue,
      issue_number: Number(issue),
      issue_key: item,
      item,
      requested_by: 'persona',
      branch: `ronin/${issue}/spec`,
      spec_dir: 'docs/ronin',
    })
    .execute();

  return id;
}

// A message of the spec, said at `at` (ronin's, when it ended); `working` while it's written.
async function saysInSpec(db: Db, session: string, author: string, text: string, at: string, status?: string): Promise<void> {
  const last = await db
    .selectFrom('spec_messages')
    .select((e) => e.fn.max('n').as('n'))
    .where('session_id', '=', session)
    .executeTakeFirst();
  const done = author === RONIN && status !== 'working';
  await db
    .insertInto('spec_messages')
    .values({
      session_id: session,
      n: Number(last?.n ?? 0) + 1,
      author,
      text,
      status: status ?? (author === RONIN ? 'done' : 'queued'),
      created_at: at,
      ended_at: done ? at : null,
    })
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
    await saysInSpec(db(), session, RONIN, 'Escribiendo', '2026-12-10T09:02:00Z', 'working');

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
    const long = 'a'.repeat(MAX_SAID - 100);
    await saysInSpec(db(), session, 'persona', long, '2026-12-10T09:00:00Z');
    await saysInSpec(db(), session, 'persona', 'Lo último', '2026-12-10T10:00:00Z');
    await saysInSpec(db(), session, 'persona', long, '2026-12-10T11:00:00Z');

    // Act
    const talk = await specTalk(db(), conversation, null);

    // Assert
    expect(talk).toBe(`[…lo anterior se omite]\n\n---\n\npersona:\nLo último\n\n---\n\npersona:\n${long}`);
  });

  it('has the changes asked live to its prototypes once they ended, with what ronin answered', async () => {
    // Arrange
    const conversation = await newConversation(db());
    const session = await specOf(db(), conversation);
    await saysInSpec(db(), session, 'persona', 'Muéstrame la lista', '2026-12-10T09:00:00Z');
    await saysInSpec(db(), session, 'persona', 'Se ve bien', '2026-12-10T11:00:00Z');
    const ask = { session_id: session, n: 1, author: 'persona', created_at: '2026-12-10T10:00:00Z' };
    await db()
      .insertInto('spec_prototype_asks')
      .values({ ...ask, text: 'El total en azul', status: 'done', reply: 'El total va en azul.', version: 2, ended_at: '2026-12-10T10:01:00Z' })
      .execute();
    await db()
      .insertInto('spec_prototype_asks')
      .values({ ...ask, text: 'Más grande', status: 'queued' })
      .execute();

    // Act
    const talk = await specTalk(db(), conversation, '2026-12-10T10:00:30.000Z');

    // Assert
    expect(talk).toBe(
      ['persona (en «Ajustar en vivo», prototipo 1):\nEl total en azul', 'ronin (prototipo 1, versión 2):\nEl total va en azul.', 'persona:\nSe ve bien'].join(
        '\n\n---\n\n',
      ),
    );
  });

  it('is nothing once the spec is closed, or without one', async () => {
    // Arrange
    const closed = await newConversation(db());
    const session = await specOf(db(), closed);
    await saysInSpec(db(), session, 'persona', 'El descuento se suma al cupón.', '2026-12-10T09:00:00Z');
    await db().updateTable('spec_sessions').set({ status: 'closed' }).where('id', '=', session).execute();
    const without = await newConversation(db());

    // Act
    const talks = [await specTalk(db(), closed, null), await specTalk(db(), without, null)];

    // Assert
    expect(talks).toEqual([null, null]);
  });
});
