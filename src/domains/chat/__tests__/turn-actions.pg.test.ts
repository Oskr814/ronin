import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import { addMessage } from '../store.js';
import { getChatAction, leaveCard, moveChatAction } from '../actions/store.js';
import { chatActionNews, startChatActions, WAITING, type ChatActions } from '../actions/session.js';
import { answered, newConversation, REPO, serving } from './helpers.js';

// A turn of the chat that asks for an action (#1081), end to end with a fake
// agent and the API played by the test: the agent asks, hears `waiting`, the
// person confirms the card, and the next turn knows it.

const ANA = 'ana-dev';
const PR = `${REPO}#27`;

describe.skipIf(!TEST_DATABASE_URL)('an action asked for in a turn of the chat', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let acting: ChatActions | null = null;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });

  afterEach(async () => {
    await acting?.server.close();
    acting = null;
  });

  afterAll(async () => {
    await drop();
  });

  // What ronin-act sends.
  async function act(name: string, input: object = {}): Promise<Record<string, unknown>> {
    const res = await fetch(`${acting!.server.url}/actions/${name}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${acting!.server.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });

    return (await res.json()) as Record<string, unknown>;
  }

  // The API: what's asking becomes a card.
  async function leavesCards(conversation: string): Promise<void> {
    for (let i = 0; i < 200; i++) {
      const row = await db
        .selectFrom('chat_actions')
        .select('id')
        .where('conversation_id', '=', conversation)
        .where('status', '=', 'asking')
        .executeTakeFirst();
      if (row) {
        await leaveCard(db, row.id, { title: 'Cerrar el pull request #27', button: 'Cerrar', notes: [] }, null);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  it('hears waiting, and on the next turn that the person confirmed it', async () => {
    // Arrange
    const conversation = await newConversation(db);
    acting = await startChatActions({ conversation: conversation.id, repo: REPO, label: 'chat', db, wait: { takeMs: 3_000, pollMs: 20 }, fromRun: () => true });
    acting.server.bind(process.pid);
    const offered = [
      { action: 'close-pr', item: PR },
      { action: 'page.actions', item: PR },
    ];
    await addMessage(db, conversation, { kind: 'person', author: ANA, text: 'Ciérralo, ya no hace falta', status: 'queued', mode: 'ask', offered });
    const heard: Array<Record<string, unknown>> = [];
    const { chat, agents } = await serving(
      db,
      conversation,
      ANA,
      [
        async () => {
          const [answer] = await Promise.all([act('pr.close', { reason: 'Ya no hace falta' }), leavesCards(conversation.id)]);
          heard.push(answer);
          return answered('Quedó una tarjeta para que confirmes el cierre.');
        },
      ],
      { actions: { asking: acting.asking, news: (since) => chatActionNews(db, conversation.id, since) } },
    );

    // Act
    await chat.turn();
    const card = await db.selectFrom('chat_actions').selectAll().where('conversation_id', '=', conversation.id).executeTakeFirstOrThrow();
    await moveChatAction(db, card.id, ['pending'], 'running', { decidedBy: ANA });
    await moveChatAction(db, card.id, ['running'], 'done', { result: {} });
    const late = await act('pr.close');
    await addMessage(db, conversation, { kind: 'person', author: ANA, text: '¿Ya está?', status: 'queued', mode: 'ask', offered });
    await chat.turn();

    // Assert
    expect(heard).toEqual([{ ok: true, status: 'waiting', done: false, message: WAITING }]);
    expect(card).toMatchObject({ item: PR, asked_by: ANA, message_n: 1, input: { reason: 'Ya no hace falta' } });
    expect((await getChatAction(db, card.id))?.status).toBe('done');
    // Between turns nobody asked for anything.
    expect(late).toEqual({ error: 'esta corrida no puede usar "pr.close"' });
    expect(agents[0]!.asked[1]).toContain('La tarjeta «Cerrar el pull request #27» se confirmó y se hizo.');
    expect(agents[0]!.asked[0]).not.toContain('La tarjeta');
  });

  it('asks only for what the page offered who wrote the message, on its item', async () => {
    // Arrange
    const conversation = await newConversation(db);
    acting = await startChatActions({ conversation: conversation.id, repo: REPO, label: 'chat', db, wait: { takeMs: 3_000, pollMs: 20 }, fromRun: () => true });
    acting.server.bind(process.pid);
    await addMessage(db, conversation, {
      kind: 'person',
      author: ANA,
      text: 'Mérgealo',
      status: 'queued',
      mode: 'ask',
      offered: [{ action: 'approve', item: PR }],
    });
    const heard: Array<Record<string, unknown>> = [];
    const { chat } = await serving(
      db,
      conversation,
      ANA,
      [
        async () => {
          heard.push(await act('pr.merge'));
          return answered('Todavía no se puede mergear.');
        },
      ],
      { actions: { asking: acting.asking, news: async () => [] } },
    );

    // Act
    await chat.turn();

    // Assert
    expect(heard).toEqual([{ error: 'esta corrida no puede usar "pr.merge"' }]);
    expect(await db.selectFrom('chat_actions').select('id').where('conversation_id', '=', conversation.id).execute()).toEqual([]);
  });
});
