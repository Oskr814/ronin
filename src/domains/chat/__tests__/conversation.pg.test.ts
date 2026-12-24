import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import type { ChatConversation } from '../conversation.js';
import { addMessage, chooseSession, getSession, listMessages, takeQueued, updateMessage } from '../store.js';
import { answered, newConversation, says, serving, type Turn } from './helpers.js';

// A person's session of the chat while its process runs (#1079), on a real
// database and with an agent that does what each test says.

const ANA = 'ana-dev';
const LUIS = 'luis-qa';
const STOPPED = answered('', { ok: false, interrupted: true });
const NO_ANSWER = answered('no arrancó', { ok: false });

describe.skipIf(!TEST_DATABASE_URL)("a person's session in the chat", () => {
  let db: Db;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });

  afterAll(async () => {
    await drop();
  });

  const shown = async (id: string, login = ANA) => (await listMessages(db, id, login)).messages.map((m) => [m.kind, m.status, m.text]);

  it('answers what is queued as one turn, and remembers the session for the next process', async () => {
    // Arrange
    const conversation = await newConversation(db);
    await says(db, conversation, ANA, '¿Por qué falla el cupón?');
    await says(db, conversation, ANA, 'En móvil');
    const { chat, agents } = await serving(db, conversation, ANA, [
      async ({ onStep }) => {
        onStep('Leyó src/cart.ts');
        return answered('Porque vence antes.');
      },
    ]);

    // Act
    const outcomes = [await chat.turn(), await chat.turn()];

    // Assert
    expect(outcomes).toEqual(['answered', 'nothing']);
    expect(agents[0]!.asked).toHaveLength(1);
    expect(agents[0]!.asked[0]).toContain('INTRO');
    expect(agents[0]!.asked[0]).toContain('En móvil');
    const { messages } = await listMessages(db, conversation.id, ANA);
    expect(messages.map((m) => [m.kind, m.status])).toEqual([
      ['person', 'done'],
      ['person', 'done'],
      ['ronin', 'done'],
    ]);
    expect(messages[2]).toMatchObject({ text: 'Porque vence antes.', replyTo: 2, sessionLogin: ANA, steps: ['Leyó src/cart.ts'] });
    expect(await getSession(db, conversation.id, ANA)).toMatchObject({ agentSession: 'session-1', agent: 'claude', checkout: '/trabajo/rama' });
  });

  it('does not read a message its writer can still take back, nor tells it to someone else, and reads it after that', async () => {
    // Arrange
    const conversation = await newConversation(db);
    await addMessage(db, conversation, { kind: 'person', author: ANA, text: 'El total esta mal', status: 'queued', holdMs: 400 });
    await says(db, conversation, LUIS, '¿Cómo va?');
    const ana = await serving(db, conversation, ANA);
    const luis = await serving(db, conversation, LUIS);

    // Act
    const early = await ana.chat.turn();
    await luis.chat.turn();
    await new Promise((resolve) => setTimeout(resolve, 450));
    const later = await ana.chat.turn();

    // Assert
    expect([early, later]).toEqual(['nothing', 'answered']);
    expect(luis.agents[0]!.asked[0]).not.toContain('El total esta mal');
    expect(ana.agents[0]!.asked[0]).toContain('El total esta mal');
  });

  it('keeps what it said between steps among them, and only its last words as the answer', async () => {
    // Arrange
    const conversation = await newConversation(db);
    await says(db, conversation, ANA, 'Corrige el total');
    const { chat } = await serving(db, conversation, ANA, [
      async ({ hooks, onStep }) => {
        hooks.onText?.('Reviso el carrito.');
        onStep('Leyó src/cart.ts');
        hooks.onText?.('Reviso el carrito.\n\nListo.');

        return answered('Listo.');
      },
    ]);

    // Act
    await chat.turn();

    // Assert
    const { messages } = await listMessages(db, conversation.id, ANA);
    expect(messages.at(-1)).toMatchObject({ text: 'Listo.', steps: [{ said: 'Reviso el carrito.' }, 'Leyó src/cart.ts'] });
  });

  it('goes on with the session of the process before, without telling it everything again', async () => {
    // Arrange
    const conversation = await newConversation(db);
    await says(db, conversation, ANA, 'Primera');
    await (await serving(db, conversation, ANA)).chat.turn();
    await says(db, conversation, ANA, 'Segunda');
    const { chat, agents } = await serving(db, conversation, ANA, [], { resume: 'session-1' });

    // Act
    await chat.turn();

    // Assert
    expect(agents[0]!.resume).toBe('session-1');
    expect(agents[0]!.asked[0]).toContain('Segunda');
    expect(agents[0]!.asked[0]).not.toContain('INTRO');
    expect(agents[0]!.asked[0]).not.toContain('Primera');
    expect(agents[0]!.asked[0]).toContain('Las claves de antes ya no valen');
  });

  it('starts a new context with what was said when it can not go on with the one before, and says so only to them', async () => {
    // Arrange
    const conversation = await newConversation(db);
    await says(db, conversation, ANA, 'Primera');
    await (await serving(db, conversation, ANA, [async () => answered('Respuesta de antes.')])).chat.turn();
    await says(db, conversation, ANA, 'Segunda');
    const { chat, agents } = await serving(db, conversation, ANA, [], { place: { agent: 'claude', checkout: '/trabajo/otra' } });

    // Act
    await chat.turn();

    // Assert
    expect(agents[0]!.asked[0]).toContain('INTRO');
    expect(agents[0]!.asked[0]).toContain('Respuesta de antes.');
    expect((await shown(conversation.id)).map(([, , text]) => text)).toContain('Contexto nuevo: ronin sigue con un resumen de lo anterior.');
    expect((await shown(conversation.id, LUIS)).map(([, , text]) => text)).not.toContain('Contexto nuevo: ronin sigue con un resumen de lo anterior.');
    expect(await getSession(db, conversation.id, ANA)).toMatchObject({ checkout: '/trabajo/otra' });
  });

  it('keeps how full the context is after each turn, and counts again from zero in a new one', async () => {
    // Arrange
    const conversation = await newConversation(db);
    await says(db, conversation, ANA, 'Primera');
    await (await serving(db, conversation, ANA, [async () => answered('Va.', { context: { used: 64_000, window: 200_000 } })])).chat.turn();
    const measured = await getSession(db, conversation.id, ANA);
    await says(db, conversation, ANA, 'Segunda');
    const { chat } = await serving(db, conversation, ANA, [async () => answered('Otra vez.')], { place: { agent: 'claude', checkout: '/trabajo/otra' } });

    // Act
    await chat.turn();

    // Assert
    expect(measured).toMatchObject({ contextUsed: 64_000, contextWindow: 200_000 });
    expect(await getSession(db, conversation.id, ANA)).toMatchObject({ contextUsed: null, contextWindow: null });
  });

  it('starts its agent again on the same context when the person chose another model, from the next turn', async () => {
    // Arrange
    const conversation = await newConversation(db);
    await says(db, conversation, ANA, 'Primera');
    const { chat, agents } = await serving(db, conversation, ANA, [], {
      choice: async () => {
        const now = (await getSession(db, conversation.id, ANA))!;

        return { model: now.model, effort: now.effort };
      },
    });
    await chat.turn();
    await chooseSession(db, conversation, ANA, { model: 'haiku', effort: 'low' });
    await says(db, conversation, ANA, 'Segunda');

    // Act
    await chat.turn();

    // Assert
    expect(agents).toHaveLength(2);
    expect(agents[0]!.stopped).toBe(true);
    expect(agents[1]).toMatchObject({ resume: 'session-1', choice: { model: 'haiku', effort: 'low' } });
    expect(agents[1]!.asked[0]).toContain('Segunda');
    expect(agents[1]!.asked[0]).not.toContain('INTRO');
  });

  it('tries again once with a new context when the session it resumed does not answer', async () => {
    // Arrange
    const conversation = await newConversation(db);
    await says(db, conversation, ANA, 'Primera');
    await (await serving(db, conversation, ANA)).chat.turn();
    await says(db, conversation, ANA, 'Segunda');
    const { chat, agents } = await serving(db, conversation, ANA, [[async () => NO_ANSWER], [async () => answered('Ahora sí.')]], { resume: 'session-1' });

    // Act
    const outcome = await chat.turn();

    // Assert
    expect(outcome).toBe('answered');
    expect(agents.map((a) => a.resume)).toEqual(['session-1', null]);
    expect(agents[0]!.stopped).toBe(true);
    expect((await shown(conversation.id)).slice(2)).toEqual([
      ['person', 'done', 'Segunda'],
      ['ronin', 'done', 'Ahora sí.'],
      ['system', 'notice', 'Contexto nuevo: ronin sigue con un resumen de lo anterior.'],
    ]);
  });

  it('keeps a session for each person, and tells each one what the other talked, once', async () => {
    // Arrange
    const conversation = await newConversation(db);
    const ana = await serving(db, conversation, ANA, [async () => answered('El cupón vence antes.')]);
    const luis = await serving(db, conversation, LUIS, [async () => answered('El envío sale de envios.ts.')]);

    // Act
    await says(db, conversation, ANA, '¿Y el cupón?');
    await ana.chat.turn();
    await says(db, conversation, LUIS, '¿Y el envío?');
    await luis.chat.turn();
    await says(db, conversation, ANA, 'Sigue');
    await ana.chat.turn();
    await says(db, conversation, ANA, 'Otra');
    await ana.chat.turn();

    // Assert
    const [, second, third] = ana.agents[0]!.asked;
    expect(luis.agents[0]!.asked[0]).toContain('El cupón vence antes.');
    expect(second).toContain('El envío sale de envios.ts.');
    expect(second).not.toContain('El cupón vence antes.');
    expect(third).not.toContain('El envío sale de envios.ts.');
    expect((await getSession(db, conversation.id, ANA))!.toldN).toBeGreaterThan((await getSession(db, conversation.id, LUIS))!.toldN);
  });

  it("leaves another person's answer still being written for the next turn, whole", async () => {
    // Arrange
    const conversation = await newConversation(db);
    const ana = await serving(db, conversation, ANA);
    await says(db, conversation, ANA, 'Hola');
    await ana.chat.turn();
    const { n } = await addMessage(db, conversation, { kind: 'ronin', sessionLogin: LUIS, text: 'A medias', status: 'working' });

    // Act
    await says(db, conversation, ANA, 'Sigue');
    await ana.chat.turn();
    await updateMessage(db, conversation, n, { text: 'Entera.', status: 'done' });
    await says(db, conversation, ANA, 'Otra');
    await ana.chat.turn();

    // Assert
    expect(ana.agents[0]!.asked[1]).not.toContain('A medias');
    expect(ana.agents[0]!.asked[2]).toContain('Entera.');
  });

  it('tells the answer under way what they write meanwhile, puts it after what it read, and answers after it what it did not read', async () => {
    // Arrange
    const conversation = await newConversation(db);
    await says(db, conversation, ANA, 'Primera');
    let chat!: ChatConversation;
    const during =
      (text: string, more: Parameters<typeof answered>[1]): Turn =>
      async ({ hooks }) => {
        await says(db, conversation, ANA, text);
        await chat.relay();
        if (!more?.unheard) hooks.onHeard?.();
        return answered('Va.', more);
      };
    const made = await serving(db, conversation, ANA, [during('Leída', {}), during('Sin leer', { unheard: 1 }), async () => answered('Esta también.')]);
    chat = made.chat;

    // Act
    await chat.turn();
    await says(db, conversation, ANA, 'Segunda');
    await chat.turn();

    // Assert
    expect(made.agents[0]!.told).toHaveLength(2);
    expect(made.agents[0]!.followed).toBe(1);
    const { messages } = await listMessages(db, conversation.id, ANA);
    expect(messages.map((m) => [m.status, m.text])).toEqual([
      ['done', 'Primera'],
      ['done', 'Leída'],
      ['done', 'Va.'],
      ['done', 'Segunda'],
      ['done', 'Va.'],
      ['done', 'Sin leer'],
      ['done', 'Esta también.'],
    ]);
    expect(messages[2]!.replyTo).toBe(messages[1]!.n);
    expect(messages[6]!.replyTo).toBe(messages[5]!.n);
  });

  it('keeps what it had written of an answer the person stopped, and says who', async () => {
    // Arrange
    const conversation = await newConversation(db);
    await says(db, conversation, ANA, 'Hola');
    let chat!: ChatConversation;
    const made = await serving(db, conversation, ANA, [
      async ({ hooks }) => {
        hooks.onText?.('Encontré el carrito y');
        chat.interrupt();
        return STOPPED;
      },
    ]);
    chat = made.chat;

    // Act
    await chat.turn();

    // Assert
    expect(made.agents[0]!.interrupted).toBe(true);
    expect((await shown(conversation.id)).slice(1)).toEqual([
      ['ronin', 'done', 'Encontré el carrito y'],
      ['system', 'notice', `${ANA} detuvo la respuesta.`],
    ]);
  });

  it('asks nothing when they stop it before the agent is asked, and says it once', async () => {
    // Arrange
    const conversation = await newConversation(db);
    await says(db, conversation, ANA, 'Hola');
    let chat!: ChatConversation;
    const made = await serving(db, conversation, ANA, [], {
      intro: async () => {
        chat.interrupt();
        return 'INTRO';
      },
    });
    chat = made.chat;

    // Act
    await chat.turn();

    // Assert
    expect(made.agents[0]!.asked).toEqual([]);
    expect(await shown(conversation.id)).toEqual([
      ['person', 'done', 'Hola'],
      ['ronin', 'notice', `${ANA} detuvo la respuesta.`],
    ]);
  });

  it('puts back in the queue what it was answering when its process goes', async () => {
    // Arrange
    const conversation = await newConversation(db);
    await says(db, conversation, ANA, 'Hola');
    let chat!: ChatConversation;
    const made = await serving(db, conversation, ANA, [
      async () => {
        chat.abandon();
        return answered('el agente se detuvo', { ok: false });
      },
    ]);
    chat = made.chat;

    // Act
    await chat.turn();

    // Assert
    expect(await shown(conversation.id)).toEqual([
      ['person', 'queued', 'Hola'],
      ['ronin', 'notice', 'La respuesta se cortó: ronin vuelve a responder en un momento.'],
    ]);
  });

  it('answers again what a process that died had taken, and says its answer was cut', async () => {
    // Arrange
    const conversation = await newConversation(db);
    await says(db, conversation, ANA, 'Hola');
    await takeQueued(db, conversation.id, ANA);
    await addMessage(db, conversation, { kind: 'ronin', sessionLogin: ANA, replyTo: 1, text: 'Iba por', status: 'working' });
    const { chat } = await serving(db, conversation, ANA);

    // Act
    await chat.recover();
    await chat.turn();

    // Assert
    expect(await shown(conversation.id)).toEqual([
      ['person', 'done', 'Hola'],
      ['ronin', 'failed', 'Iba por\n\nLa respuesta se cortó porque ronin se reinició.'],
      ['ronin', 'done', 'Listo.'],
    ]);
  });

  it('waits for the quota, before a turn or in the middle of one, and says until when once', async () => {
    // Arrange
    const conversation = await newConversation(db);
    await says(db, conversation, ANA, 'Hola');
    let until: string | null = 'hoy a las 14:30';
    const { chat } = await serving(db, conversation, ANA, [async () => answered("You've hit your session limit", { ok: false })], {
      quotaWait: async () => until,
    });

    // Act
    const before = [await chat.turn(), await chat.turn()];
    const waiting = (await getSession(db, conversation.id, ANA))!.waiting;
    const lines = await shown(conversation.id);
    until = null;
    const during = await chat.turn();

    // Assert
    expect([...before, during]).toEqual(['quota', 'quota', 'quota']);
    expect(waiting).toEqual({ text: 'Sin cuota del agente: el mensaje espera y ronin responde hoy a las 14:30.' });
    expect(lines).toEqual([
      ['person', 'queued', 'Hola'],
      ['system', 'notice', waiting!.text],
    ]);
    expect((await shown(conversation.id))[0]).toEqual(['person', 'queued', 'Hola']);
    expect((await getSession(db, conversation.id, ANA))!.waiting?.text).toContain('cuando vuelva la cuota');
  });

  it('says why it could not answer, keeps its session and takes the next message', async () => {
    // Arrange
    const conversation = await newConversation(db);
    await says(db, conversation, ANA, 'Hola');
    const { chat } = await serving(db, conversation, ANA, [
      async () => {
        throw new Error('el agente no arrancó\ndetalle');
      },
    ]);

    // Act
    const failed = await chat.turn();
    await says(db, conversation, ANA, 'Otra vez');
    const next = await chat.turn();

    // Assert
    expect([failed, next]).toEqual(['failed', 'answered']);
    expect((await shown(conversation.id))[1]).toEqual([
      'ronin',
      'failed',
      'No se pudo responder: el agente no arrancó. Vuelve a escribir el mensaje para intentarlo de nuevo.',
    ]);
  });

  it('tells each turn that its work is blocked, and answers all the same when that can not be read (#1085)', async () => {
    // Arrange
    const conversation = await newConversation(db);
    const reads = ['El trabajo de #12 está bloqueado desde ayer: falta una respuesta.', new Error('la base no responde')];
    const blocked = async () => {
      const read = reads.shift();
      if (read instanceof Error) throw read;

      return read ?? null;
    };
    const { chat, agents } = await serving(db, conversation, ANA, [async () => answered('Anoto.'), async () => answered('Va.')], { blocked });

    // Act
    await says(db, conversation, ANA, 'Sí, se suma al cupón');
    await chat.turn();
    await says(db, conversation, ANA, '¿Y ahora?');
    const second = await chat.turn();

    // Assert
    expect(agents[0]!.asked[0]).toContain('El trabajo de #12 está bloqueado desde ayer: falta una respuesta.');
    expect(second).toBe('answered');
    expect(agents[0]!.asked[1]).not.toContain('bloqueado');
  });
});
