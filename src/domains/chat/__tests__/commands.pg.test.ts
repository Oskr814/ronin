import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import { CLEARED, COMPACTED, NOTHING_TO_COMPACT } from '../commands.js';
import { addMessage, getSession, listMessages } from '../store.js';
import type { Conversation } from '../types.js';
import { answered, newConversation, says, serving } from './helpers.js';

// What a person asks of their own session (#1079): Compactar and Limpiar,
// done by its process between two turns, on a real database and with an
// agent that does what each test says.

const ANA = 'ana-dev';
const LUIS = 'luis-qa';

describe.skipIf(!TEST_DATABASE_URL)('what a person asks of their session in the chat', () => {
  let db: Db;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });

  afterAll(async () => {
    await drop();
  });

  const asks = (conversation: Conversation, skill: 'compact' | 'clear', login = ANA) =>
    addMessage(db, conversation, { kind: 'person', author: login, text: '', status: 'queued', mode: 'ask', skill, visibleTo: login });

  const lines = async (id: string, login: string) => (await listMessages(db, id, login)).messages.filter((m) => m.status === 'notice').map((m) => m.text);

  it('compacts the session that goes on, and says so only to whoever asked', async () => {
    // Arrange
    const conversation = await newConversation(db);
    await says(db, conversation, ANA, '¿Qué hace el carrito?');
    const { chat, agents } = await serving(db, conversation, ANA, [
      async () => answered('Suma los productos.', { context: { used: 150_000, window: 200_000 } }),
    ]);
    await chat.turn();
    const { n } = await asks(conversation, 'compact');

    // Act
    const outcome = await chat.turn();

    // Assert
    expect(outcome).toBe('answered');
    expect(agents).toHaveLength(1);
    expect(agents[0]!.compacted).toBe(1);
    expect(await lines(conversation.id, ANA)).toEqual([COMPACTED]);
    expect(await lines(conversation.id, LUIS)).toEqual([]);
    const { messages } = await listMessages(db, conversation.id, ANA);
    expect(messages.find((m) => m.n === n)?.status).toBe('done');
    expect(await getSession(db, conversation.id, ANA)).toMatchObject({ agentSession: 'session-1', contextUsed: null, contextWindow: null });
  });

  it('compacts nothing in a session that has no context yet', async () => {
    // Arrange
    const conversation = await newConversation(db);
    const { chat, agents } = await serving(db, conversation, ANA);
    await asks(conversation, 'compact');

    // Act
    await chat.turn();

    // Assert
    expect(agents[0]!.compacted).toBe(0);
    expect(await lines(conversation.id, ANA)).toEqual([NOTHING_TO_COMPACT]);
  });

  it('says why when its agent can not compact', async () => {
    // Arrange
    const conversation = await newConversation(db);
    await says(db, conversation, ANA, 'Hola');
    const { chat, agents } = await serving(db, conversation, ANA);
    await chat.turn();
    agents[0]!.compact = undefined;
    await asks(conversation, 'compact');

    // Act
    await chat.turn();

    // Assert
    expect(await lines(conversation.id, ANA)).toEqual(['No se pudo compactar: este agente no compacta su contexto.']);
  });

  it('starts a clean context after Limpiar, without telling what was said before it again', async () => {
    // Arrange
    const conversation = await newConversation(db);
    await says(db, conversation, ANA, 'El cupón VERANO falla');
    await says(db, conversation, LUIS, 'En móvil también');
    const { chat, agents } = await serving(db, conversation, ANA, [[async () => answered('Vence antes.')], []]);
    await chat.turn();
    await asks(conversation, 'clear');
    await chat.turn();
    await says(db, conversation, ANA, '¿Y el envío?');

    // Act
    await chat.turn();

    // Assert
    expect(agents).toHaveLength(2);
    expect(agents[0]!.stopped).toBe(true);
    expect(agents[1]!.resume).toBeNull();
    const prompt = agents[1]!.asked[0]!;
    expect(prompt).toContain('INTRO');
    expect(prompt).toContain('¿Y el envío?');
    expect(prompt).not.toContain('VERANO');
    expect(prompt).not.toContain('Vence antes.');
    expect(prompt).not.toContain('Contexto nuevo');
    expect(await lines(conversation.id, ANA)).toEqual([CLEARED]);
    const line = (await listMessages(db, conversation.id, ANA)).messages.find((m) => m.text === CLEARED)!;
    expect(await getSession(db, conversation.id, ANA)).toMatchObject({ contextFrom: line.n, agentSession: 'session-2' });
  });

  it('answers what came before the request first, and what came after once it is done', async () => {
    // Arrange
    const conversation = await newConversation(db);
    await says(db, conversation, ANA, 'Antes');
    await asks(conversation, 'clear');
    await says(db, conversation, ANA, 'Después');
    const { chat, agents } = await serving(db, conversation, ANA, [[], []]);

    // Act
    const outcomes = [await chat.turn(), await chat.turn(), await chat.turn(), await chat.turn()];

    // Assert
    expect(outcomes).toEqual(['answered', 'answered', 'answered', 'nothing']);
    expect(agents[0]!.asked).toHaveLength(1);
    expect(agents[0]!.asked[0]).toContain('Antes');
    expect(agents[0]!.asked[0]).not.toContain('Después');
    expect(agents[1]!.asked[0]).toContain('Después');
    expect(agents[1]!.asked[0]).not.toContain('Antes');
  });

  it('does not tell the agent a request that comes while it answers', async () => {
    // Arrange
    const conversation = await newConversation(db);
    await says(db, conversation, ANA, 'Primera');
    let asked = async () => {};
    const { chat, agents } = await serving(db, conversation, ANA, [
      async () => {
        await asked();
        await chat.relay();

        return answered('Listo.');
      },
    ]);
    asked = async () => {
      await asks(conversation, 'compact');
    };

    // Act
    await chat.turn();
    await chat.turn();

    // Assert
    expect(agents[0]!.told).toEqual([]);
    expect(agents[0]!.compacted).toBe(1);
  });

  it('waits for quota before it compacts', async () => {
    // Arrange
    const conversation = await newConversation(db);
    await says(db, conversation, ANA, 'Hola');
    let waiting: string | null = null;
    const { chat, agents } = await serving(db, conversation, ANA, [], { quotaWait: async () => waiting });
    await chat.turn();
    await asks(conversation, 'compact');
    waiting = 'a las 15:00';

    // Act
    const outcome = await chat.turn();

    // Assert
    expect(outcome).toBe('quota');
    expect(agents[0]!.compacted).toBe(0);
    const request = (await listMessages(db, conversation.id, ANA)).messages.find((m) => m.skill === 'compact');
    expect(request?.status).toBe('queued');
  });
});
