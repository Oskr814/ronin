import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import { addMessage } from '../store.js';
import { askChatAction, getChatAction, moveChatAction, type ChatActionCard } from '../actions/store.js';
import { chatActionNews, startChatActions, type ChatActions } from '../actions/session.js';
import { answered, newConversation, REPO, serving } from './helpers.js';

// A turn of the chat that asks for an action (#1081), end to end with a fake
// agent and the API played by the test: the agent asks, the API does it at
// once and keeps its card (#1334), the agent hears how it ended, and the
// next turn is told only what it didn't hear: a card that ended later.

const ANA = 'ana-dev';
const PR = `${REPO}#27`;
const CARD: ChatActionCard = { title: 'Cerrar el pull request #27', button: 'Cerrar', notes: [] };
const OFFERED = [
  { action: 'close-pr', item: PR },
  { action: 'page.actions', item: PR },
];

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

  // The API: what's asking runs at once with its card, and ends as `end` says (still running, done or failed).
  async function takes(conversation: string, end: 'running' | 'done' | 'failed'): Promise<void> {
    for (let i = 0; i < 200; i++) {
      const row = await db
        .selectFrom('chat_actions')
        .select('id')
        .where('conversation_id', '=', conversation)
        .where('status', '=', 'asking')
        .executeTakeFirst();
      if (row) {
        await moveChatAction(db, row.id, ['asking'], 'running', { decidedBy: ANA, card: CARD });
        if (end === 'done') await moveChatAction(db, row.id, ['running'], 'done', { result: {} });
        if (end === 'failed') await moveChatAction(db, row.id, ['running'], 'failed', { error: 'GitHub no responde' });

        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  // A conversation whose first turn asks to close the pull request, and whose second asks nothing. One
  // that stays running is heard so at once (`runMs: 0`), not after the wait for its end.
  async function closing(end: 'running' | 'done' | 'failed') {
    const conversation = await newConversation(db);
    acting = await startChatActions({
      conversation: conversation.id,
      repo: REPO,
      label: 'chat',
      db,
      wait: { takeMs: 3_000, pollMs: 20, ...(end === 'running' ? { runMs: 0 } : {}) },
      fromRun: () => true,
    });
    acting.server.bind(process.pid);
    await addMessage(db, conversation, { kind: 'person', author: ANA, text: 'Ciérralo, ya no hace falta', status: 'queued', mode: 'ask', offered: OFFERED });
    const heard: Array<Record<string, unknown>> = [];
    const heardBy = acting.heard;
    const served = await serving(
      db,
      conversation,
      ANA,
      [
        async () => {
          const [answer] = await Promise.all([act('pr.close', { reason: 'Ya no hace falta' }), takes(conversation.id, end)]);
          heard.push(answer);
          return answered('Listo.');
        },
      ],
      { actions: { asking: acting.asking, news: (since) => chatActionNews(db, conversation.id, since, { heard: heardBy }) } },
    );
    const next = () => addMessage(db, conversation, { kind: 'person', author: ANA, text: '¿Ya está?', status: 'queued', mode: 'ask', offered: OFFERED });

    return { conversation, heard, next, ...served };
  }

  it('hears done, and the next turn isn’t told it again', async () => {
    // Arrange
    const { conversation, heard, next, chat, agents } = await closing('done');

    // Act
    await chat.turn();
    const card = await db.selectFrom('chat_actions').selectAll().where('conversation_id', '=', conversation.id).executeTakeFirstOrThrow();
    const late = await act('pr.close');
    await next();
    await chat.turn();

    // Assert
    expect(heard).toEqual([{ ok: true, status: 'done', done: true }]);
    expect(card).toMatchObject({ item: PR, asked_by: ANA, decided_by: ANA, message_n: 1, input: { reason: 'Ya no hace falta' }, status: 'done' });
    // Between turns nobody asked for anything.
    expect(late).toEqual({ error: 'esta corrida no puede usar "pr.close"' });
    expect(agents[0]!.asked[1]).not.toContain('La tarjeta');
  });

  it('hears running, and the next turn is told how it ended', async () => {
    // Arrange
    const { conversation, heard, next, chat, agents } = await closing('running');

    // Act
    await chat.turn();
    const card = await db.selectFrom('chat_actions').select('id').where('conversation_id', '=', conversation.id).executeTakeFirstOrThrow();
    await moveChatAction(db, card.id, ['running'], 'done', { result: {} });
    await next();
    await chat.turn();

    // Assert
    expect(heard).toEqual([{ ok: true, status: 'running', done: false, message: expect.any(String) }]);
    expect(agents[0]!.asked[1]).toContain('La tarjeta «Cerrar el pull request #27» se hizo.');
    expect(agents[0]!.asked[0]).not.toContain('La tarjeta');
  });

  it('hears the failure, and the next turn is told of the retry from the page but not the failure again', async () => {
    // Arrange
    const { conversation, heard, next, chat, agents } = await closing('failed');

    // Act
    await chat.turn();
    const failed = (await db.selectFrom('chat_actions').selectAll().where('conversation_id', '=', conversation.id).executeTakeFirstOrThrow()).id;
    const first = (await getChatAction(db, failed))!;
    const again = await askChatAction(db, {
      conversationId: conversation.id,
      messageN: first.messageN,
      repo: first.repo,
      item: first.item,
      name: first.name,
      action: first.action,
      input: first.input,
      askedBy: ANA,
    });
    await moveChatAction(db, again.id, ['asking'], 'running', { decidedBy: ANA, card: CARD });
    await moveChatAction(db, again.id, ['running'], 'done', { result: {} });
    await next();
    await chat.turn();

    // Assert
    expect(heard).toEqual([{ error: 'GitHub no responde' }]);
    expect(agents[0]!.asked[1]).toContain('La tarjeta «Cerrar el pull request #27» se hizo.');
    expect(agents[0]!.asked[1]).not.toContain('falló');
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
