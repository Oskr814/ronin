import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { changingSchema, TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import { addMessage, moveToEnd, openConversation } from '../store.js';
import { askChatAction, getChatAction, leaveCard, moveChatAction, settleCards, type ChatActionCard, type NewChatAction } from '../actions/store.js';
import { NOT_TAKEN, waitChatAction } from '../actions/wait.js';
import type { Conversation } from '../types.js';

// What ronin asks for from the chat (#1081), as Postgres keeps it: every
// step is conditional, so nothing runs twice.

const REPO = 'northwind/shoppingcart';
const CARD: ChatActionCard = { title: 'Cerrar el pull request #27', button: 'Cerrar', notes: [] };

describe.skipIf(!TEST_DATABASE_URL)("the chat's actions", () => {
  let db: Db;
  let drop: () => Promise<void>;
  let n = 100;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });

  afterAll(async () => {
    await drop();
  });

  // A conversation of its own for each test, with the person's message.
  async function asked(
    over: Partial<NewChatAction> = {},
  ): Promise<{ conversation: Conversation; message: number; ask: (more?: Partial<NewChatAction>) => ReturnType<typeof askChatAction> }> {
    n++;
    const conversation = await openConversation(db, REPO, { item: `${REPO}#${n}`, kind: 'change', related: [] });
    const message = (await addMessage(db, conversation, { kind: 'person', author: 'persona', text: 'Ciérralo', status: 'taken' })).n;
    const base: NewChatAction = {
      conversationId: conversation.id,
      messageN: message,
      repo: REPO,
      item: `${REPO}#${n}`,
      name: 'pr.close',
      action: 'close-pr',
      input: {},
      askedBy: 'persona',
      ...over,
    };

    return { conversation, message, ask: (more = {}) => askChatAction(db, { ...base, ...more }) };
  }

  it('runs a card once when it is confirmed twice at once', async () => {
    // Arrange
    const { ask } = await asked();
    const action = await ask();
    await leaveCard(db, action.id, CARD, 'abc');

    // Act
    const both = await Promise.all([1, 2].map(() => moveChatAction(db, action.id, ['pending'], 'running', { decidedBy: 'persona' })));

    // Assert
    expect(both.filter((b) => b !== null)).toHaveLength(1);
    expect((await getChatAction(db, action.id))?.status).toBe('running');
  });

  it('replaces the card of the same action that waited, and keeps one pending', async () => {
    // Arrange
    const { ask } = await asked();
    const first = await ask({ input: { reason: 'Otro enfoque' } });
    await leaveCard(db, first.id, CARD, null);
    const second = await ask({ input: { reason: 'Ya no hace falta' } });

    // Act
    const left = await leaveCard(db, second.id, { ...CARD, text: { label: 'Motivo', value: 'Ya no hace falta' } }, null);

    // Assert
    expect(left?.status).toBe('pending');
    expect((await getChatAction(db, first.id))?.status).toBe('replaced');
  });

  it('refuses two pending cards of the same action on the same page', async () => {
    // Arrange
    const { ask } = await asked();
    const [a, b] = [await ask(), await ask()];
    await leaveCard(db, a.id, CARD, null);

    // Act
    const second = db.updateTable('chat_actions').set({ status: 'pending' }).where('id', '=', b.id).execute();

    // Assert
    await expect(second).rejects.toMatchObject({ code: '23505' });
  });

  it("fails one the API didn't take in time, and the API can't take it late", async () => {
    // Arrange
    const { ask } = await asked();
    const action = await ask();

    // Act
    const waited = await waitChatAction(db, action.id, { takeMs: 30, pollMs: 10 });
    const late = await moveChatAction(db, action.id, ['asking'], 'running');

    // Assert
    expect(waited).toMatchObject({ status: 'failed', error: NOT_TAKEN });
    expect(late).toBeNull();
  });

  it('waits for one the API took before the time ran out, until it ends', async () => {
    // Arrange
    const { ask } = await asked({ name: 'thread.resolve', action: 'resolve-thread' });
    const action = await ask();
    await moveChatAction(db, action.id, ['asking'], 'running');

    // Act
    const waiting = waitChatAction(db, action.id, { takeMs: 30, pollMs: 10 });
    await new Promise((resolve) => setTimeout(resolve, 80));
    await moveChatAction(db, action.id, ['running'], 'done', { result: { ok: true } });

    // Assert
    expect(await waiting).toMatchObject({ status: 'done', result: { ok: true } });
  });

  it('follows its message when ronin moves it to the end of the conversation', async () => {
    // Arrange
    const { conversation, ask } = await asked();
    const answer = (await addMessage(db, conversation, { kind: 'ronin', text: '', status: 'working', sessionLogin: 'persona' })).n;
    await addMessage(db, conversation, { kind: 'person', author: 'persona', text: 'Y el motivo', status: 'queued' });
    const action = await ask({ messageN: answer });

    // Act
    const moved = await moveToEnd(db, conversation, answer, answer + 1);

    // Assert
    expect(moved).not.toBe(answer);
    expect((await getChatAction(db, action.id))?.messageN).toBe(moved);
  });

  it("settles the cards of an action done with the page's button, by who did it", async () => {
    // Arrange
    const { ask } = await asked();
    const action = await ask();
    await leaveCard(db, action.id, CARD, null);

    // Act
    const settled = await settleCards(db, REPO, [action.item, `${REPO}#1`], 'close-pr', 'otra-persona');

    // Assert
    expect(settled.map((s) => s.id)).toEqual([action.id]);
    expect(await getChatAction(db, action.id)).toMatchObject({ status: 'done', decidedBy: 'otra-persona', result: { from: 'page' } });
  });

  it('migrates down and up again', async () => {
    // Arrange
    const migration = await import('@platform/db/migrations/0086_chat_actions.js');

    // Act
    await changingSchema(() => migration.down(db as never));
    await changingSchema(() => migration.up(db as never));

    // Assert
    expect(await db.selectFrom('chat_actions').select('id').execute()).toEqual([]);
  });
});
