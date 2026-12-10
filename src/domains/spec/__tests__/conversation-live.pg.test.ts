import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import type { TurnHooks, TurnResult } from '@platform/integrations/contract/agent.js';
import { SpecConversation, type SpecAgent } from '../conversation.js';
import { addMessage, createSession, listMessages, type SpecSession } from '../store.js';
import { FakeAgent, fakeOps, newSession } from './conversation-helpers.js';

// A spec's conversation while ronin answers (#931): what the team writes
// reaches the answer under way, the agent answers on its own what it didn't
// read, and whoever wrote can stop the answer.

const answered = (reply: string, more: Partial<TurnResult> = {}): TurnResult => ({
  ok: true,
  reply,
  costUsd: 0.1,
  durationMs: 500,
  interrupted: false,
  ...more,
});

type Turn = (c: { hooks: TurnHooks; onStep: (line: string) => void }) => Promise<TurnResult>;

// An agent whose process stays up: each turn does what its script says.
class LiveAgent implements SpecAgent {
  busy = false;
  sessionId: string | null = 'agent-session-1';
  starting = true;
  asked: string[] = [];
  told: string[] = [];
  followed = 0;
  interrupted = false;

  constructor(private readonly turns: Turn[]) {}

  async ask(text: string, onStep: (line: string) => void, hooks: TurnHooks = {}): Promise<TurnResult> {
    this.asked.push(text);

    return this.run(onStep, hooks);
  }

  tell(text: string): boolean {
    if (!this.busy) return false;
    this.told.push(text);

    return true;
  }

  async follow(onStep: (line: string) => void, hooks: TurnHooks = {}): Promise<TurnResult> {
    this.followed++;

    return this.run(onStep, hooks);
  }

  interrupt(): void {
    this.interrupted = true;
  }

  private async run(onStep: (line: string) => void, hooks: TurnHooks): Promise<TurnResult> {
    this.busy = true;
    try {
      return await (this.turns.shift() ?? (async () => answered('Listo.')))({ hooks, onStep });
    } finally {
      this.busy = false;
      this.starting = false;
    }
  }
}

const keyOf = (text: string) => /clave="([^"]+)"/.exec(text)?.[1];

describe.skipIf(!TEST_DATABASE_URL)("a spec's conversation while ronin answers (#931)", () => {
  let db: Db;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });

  afterAll(async () => {
    await drop();
  });

  async function started(turns: (c: { session: SpecSession; conversation: () => SpecConversation }) => Turn[]) {
    const session = await createSession(db, newSession());
    await addMessage(db, session, { author: 'ana-dev', text: 'Descuentos por volumen', status: 'queued' });
    let conversation!: SpecConversation;
    const agent = new LiveAgent(turns({ session, conversation: () => conversation }));
    const files = new Set<string>();
    conversation = new SpecConversation({ db, session, agent, ops: fakeOps(files), intro: async () => 'INTRO', quotaWait: async () => null });

    return { session, agent, conversation };
  }

  it('tells the answer under way a message written meanwhile, marked with the key, and answers it there once read', async () => {
    // Arrange
    const { session, agent, conversation } = await started(({ session, conversation }) => [
      async ({ hooks, onStep }) => {
        onStep('Leyó src/cart.ts');
        await addMessage(db, session, { author: 'luis-qa', text: 'Y los cupones', status: 'queued' });
        await conversation().relay({ type: 'spec' });
        hooks.onHeard?.();
        return answered('Respondí las dos cosas.');
      },
    ]);

    // Act
    const outcome = await conversation.turn();

    // Assert
    expect(outcome).toBe('answered');
    expect(agent.told).toHaveLength(1);
    expect(agent.told[0]).toContain('de="luis-qa"');
    expect(agent.told[0]).toContain('Y los cupones');
    expect(keyOf(agent.told[0]!)).toBe(keyOf(agent.asked[0]!));
    expect(agent.followed).toBe(0);
    const messages = await listMessages(db, session.id);
    expect(messages.map((m) => [m.author, m.status, m.text])).toEqual([
      ['ana-dev', 'done', 'Descuentos por volumen'],
      ['ronin', 'done', 'Respondí las dos cosas.'],
      ['luis-qa', 'done', 'Y los cupones'],
    ]);
  });

  it('answers in an answer of its own what the last one ended without reading', async () => {
    // Arrange
    const { session, agent, conversation } = await started(({ session, conversation }) => [
      async () => {
        await addMessage(db, session, { author: 'luis-qa', text: 'Y los cupones', status: 'queued' });
        await conversation().relay({ type: 'spec' });
        return answered('Por volumen, entonces.', { unheard: 1 });
      },
      async () => answered('Los cupones no se acumulan.'),
    ]);

    // Act
    const outcome = await conversation.turn();

    // Assert
    expect(outcome).toBe('answered');
    expect(agent.asked).toHaveLength(1);
    expect(agent.followed).toBe(1);
    const messages = await listMessages(db, session.id);
    expect(messages.map((m) => [m.author, m.status, m.text])).toEqual([
      ['ana-dev', 'done', 'Descuentos por volumen'],
      ['ronin', 'done', 'Por volumen, entonces.'],
      ['luis-qa', 'done', 'Y los cupones'],
      ['ronin', 'done', 'Los cupones no se acumulan.'],
    ]);
  });

  it('keeps what it had written of an answer someone stopped, and says who', async () => {
    // Arrange
    const shown = 'Encontré el carrito en src/cart.ts y el descuento se aplica al total antes de los impuestos, así que';
    const { session, agent, conversation } = await started(({ conversation }) => [
      async ({ hooks }) => {
        hooks.onText?.(`${shown}\n<!-- ronin:turn`);
        await conversation().relay({ type: 'spec', interrupt: 'ana-dev' });
        return answered('', { ok: false, interrupted: true });
      },
    ]);

    // Act
    const outcome = await conversation.turn();

    // Assert
    expect(outcome).toBe('answered');
    expect(agent.interrupted).toBe(true);
    const messages = await listMessages(db, session.id);
    expect(messages.slice(1).map((m) => [m.author, m.status, m.text])).toEqual([
      ['ronin', 'done', shown],
      ['ronin', 'notice', 'ana-dev detuvo la respuesta.'],
    ]);
  });

  it('leaves what a stopped answer did not read for the next turn, without answering it on its own', async () => {
    // Arrange
    const { session, agent, conversation } = await started(({ session, conversation }) => [
      async () => {
        await addMessage(db, session, { author: 'luis-qa', text: 'Y los cupones', status: 'queued' });
        await conversation().relay({ type: 'spec' });
        await conversation().relay({ type: 'spec', interrupt: 'ana-dev' });
        return answered('', { ok: false, interrupted: true, unheard: 1 });
      },
    ]);

    // Act
    await conversation.turn();

    // Assert
    expect(agent.followed).toBe(0);
    const messages = await listMessages(db, session.id);
    expect(messages.find((m) => m.author === 'luis-qa')?.status).toBe('queued');
  });

  it('tells a new process of the agent a new key, and not one that stays up', async () => {
    // Arrange
    const { session, agent, conversation } = await started(() => []);

    // Act
    await conversation.turn();
    await addMessage(db, session, { author: 'ana-dev', text: 'Sigue', status: 'queued' });
    await conversation.turn();
    agent.starting = true;
    await addMessage(db, session, { author: 'ana-dev', text: 'Y ahora', status: 'queued' });
    await conversation.turn();

    // Assert
    expect(agent.asked[0]).toContain('La clave es secreta');
    expect(agent.asked[1]).not.toContain('La clave es secreta');
    expect(keyOf(agent.asked[1]!)).toBe(keyOf(agent.asked[0]!));
    expect(agent.asked[2]).toContain('Las claves de antes ya no valen');
    expect(keyOf(agent.asked[2]!)).not.toBe(keyOf(agent.asked[0]!));
  });

  it('leaves a message queued for the next turn when the agent takes none in the middle of an answer', async () => {
    // Arrange
    const session = await createSession(db, newSession());
    await addMessage(db, session, { author: 'ana-dev', text: 'Hola', status: 'queued' });
    const files = new Set<string>();
    const agent = new FakeAgent([{ reply: 'Hola.' }, { reply: 'Los cupones no se acumulan.' }], files);
    const conversation = new SpecConversation({ db, session, agent, ops: fakeOps(files), intro: async () => 'INTRO', quotaWait: async () => null });
    await conversation.turn();
    await addMessage(db, session, { author: 'luis-qa', text: 'Y los cupones', status: 'queued' });

    // Act
    await conversation.relay({ type: 'spec' });
    const queued = (await listMessages(db, session.id)).at(-1)!.status;
    await conversation.turn();

    // Assert
    expect(queued).toBe('queued');
    expect(agent.asked[1]).toContain('Y los cupones');
  });
});
