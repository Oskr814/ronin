import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import type { TurnResult } from '@platform/integrations/contract/agent.js';
import { CHANGE_TEXT, type ChangeOps } from '../change.js';
import { getSession, listMessages } from '../store.js';
import { answered, newConversation, says, serving } from './helpers.js';

// A turn in Cambiar (#1079), on a real database, with an agent that does
// what each test says and a workshop in memory: held while the turn runs,
// one commit of what the agent wrote, and nothing left when it's stopped.

const ANA = 'ana-dev';
const RUN = 'Espera a que termine la corrida de fix-ci; después sigue solo.';
const SUBJECT_RULE = 'El asunto se escribe como los commits de la rama:\n- feat: PYT-1 cobrar con tarjeta';

// The workshop as change-ops.ts gives it, in memory.
class FakeWorkshop implements ChangeOps {
  busy = false;
  refusal: string | null = null;
  held = 0;
  commits: Array<{ files: string[]; reply: string }> = [];
  dropped: Array<{ files: string[]; why: string }> = [];
  begun: Array<{ login: string; n: number; request: string }> = [];

  async refused(): Promise<string | null> {
    return this.refusal;
  }

  async hold(fn: () => Promise<void>): Promise<boolean> {
    if (this.busy) return false;
    this.held++;
    await fn();

    return true;
  }

  async holder(): Promise<string> {
    return RUN;
  }

  async subjectRule(): Promise<string> {
    return SUBJECT_RULE;
  }

  async begin(asked: { login: string; n: number; request: string }) {
    this.begun.push(asked);
    const files = new Set<string>();

    return {
      onEdit: (path: string) => void files.add(path),
      commit: async (reply: string, _fix: (text: string) => Promise<TurnResult>) => {
        this.commits.push({ files: [...files], reply });

        return { text: reply.replace(/\nCommit: .*$/, ''), line: files.size ? 'Quedó en el commit `c0ffee1`, sin enviar: «El botón dice Pagar».' : null };
      },
      drop: async (why: string) => void this.dropped.push({ files: [...files], why }),
    };
  }
}

describe.skipIf(!TEST_DATABASE_URL)('a turn of the chat in Cambiar', () => {
  let db: Db;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });

  afterAll(async () => {
    await drop();
  });

  const answers = async (id: string) => (await listMessages(db, id, ANA)).messages.filter((m) => m.kind === 'ronin');

  it('changes the branch holding its workshop, and leaves one commit of what the agent wrote', async () => {
    // Arrange
    const conversation = await newConversation(db);
    const n = await says(db, conversation, ANA, 'Que el botón diga «Pagar»', 'change');
    const workshop = new FakeWorkshop();
    const { chat, agents } = await serving(
      db,
      conversation,
      ANA,
      [
        [],
        [
          async ({ onEdit }) => {
            onEdit?.('src/cart.tsx');

            return answered('Cambié el texto del botón en `src/cart.tsx:12`.\nCommit: El botón dice Pagar');
          },
        ],
      ],
      { change: workshop },
    );

    // Act
    const outcome = await chat.turn();

    // Assert
    expect(outcome).toBe('answered');
    expect(workshop.held).toBe(1);
    expect(agents[1]!.choice.mode).toBe('change');
    expect(agents[1]!.asked[0]).toContain(CHANGE_TEXT);
    expect(agents[1]!.asked[0]).toContain(SUBJECT_RULE);
    expect(agents[1]!.asked[0]).toContain('`ronin-act preview.restart`');
    expect(workshop.begun).toEqual([{ login: ANA, n, request: 'Que el botón diga «Pagar»' }]);
    expect(workshop.commits).toEqual([{ files: ['src/cart.tsx'], reply: 'Cambié el texto del botón en `src/cart.tsx:12`.\nCommit: El botón dice Pagar' }]);
    expect((await answers(conversation.id))[0]).toMatchObject({
      status: 'done',
      text: 'Cambié el texto del botón en `src/cart.tsx:12`.\n\nQuedó en el commit `c0ffee1`, sin enviar: «El botón dice Pagar».',
    });
  });

  it('tells a session resumed from before, without the introduction, to restart the preview when it does not reload the change', async () => {
    // Arrange
    const conversation = await newConversation(db);
    await says(db, conversation, ANA, 'Que el total incluya el impuesto', 'change');
    const { chat, agents } = await serving(db, conversation, ANA, [[], [async () => answered('Listo.')]], {
      change: new FakeWorkshop(),
      resume: 'session-1',
    });

    // Act
    await chat.turn();

    // Assert
    const asked = agents[1]!.asked[0]!;
    expect(agents[1]!.resume).toBe('session-1');
    expect(asked).not.toContain('INTRO');
    expect(asked).toContain('corre `ronin-act preview.restart` una vez');
  });

  it('waits while a run has the workshop, says why once, and goes on by itself when it ends', async () => {
    // Arrange
    const conversation = await newConversation(db);
    await says(db, conversation, ANA, 'Que el botón diga «Pagar»', 'change');
    const workshop = new FakeWorkshop();
    workshop.busy = true;
    const { chat } = await serving(db, conversation, ANA, [[], [async () => answered('Listo.\nCommit: Pagar')]], { change: workshop });

    // Act
    const first = await chat.turn();
    const again = await chat.turn();
    const waiting = (await getSession(db, conversation.id, ANA))?.waiting;
    workshop.busy = false;
    const after = await chat.turn();

    // Assert
    expect([first, again, after]).toEqual(['nothing', 'nothing', 'answered']);
    expect(waiting).toEqual({ text: RUN });
    const { messages } = await listMessages(db, conversation.id, ANA);
    expect(messages.filter((m) => m.text === RUN)).toHaveLength(1);
    expect(messages.find((m) => m.kind === 'person')?.status).toBe('done');
    expect((await getSession(db, conversation.id, ANA))?.waiting).toBeNull();
  });

  it("doesn't change anything while another person has unsent changes, and says why", async () => {
    // Arrange
    const conversation = await newConversation(db);
    await says(db, conversation, ANA, 'Que el botón diga «Pagar»', 'change');
    const workshop = new FakeWorkshop();
    workshop.refusal = 'luis-qa tiene cambios sin enviar en este pull request: hasta que los envíe o los descarte, solo esa persona pide cambios';
    const { chat, agents } = await serving(db, conversation, ANA, [], { change: workshop });

    // Act
    const outcome = await chat.turn();

    // Assert
    expect(outcome).toBe('failed');
    expect(workshop.held).toBe(0);
    expect(agents.flatMap((a) => a.asked)).toEqual([]);
    const [answer] = await answers(conversation.id);
    expect(answer).toMatchObject({ status: 'failed' });
    expect(answer!.text).toMatch(/^No se pudo cambiar la rama: luis-qa tiene cambios sin enviar/);
    const { messages } = await listMessages(db, conversation.id, ANA);
    expect(messages.find((m) => m.kind === 'person')?.status).toBe('done');
  });

  it('throws away what the agent wrote when Detener stops it', async () => {
    // Arrange
    const conversation = await newConversation(db);
    await says(db, conversation, ANA, 'Que el botón diga «Pagar»', 'change');
    const workshop = new FakeWorkshop();
    let chat: Awaited<ReturnType<typeof serving>>['chat'] | null = null;
    ({ chat } = await serving(
      db,
      conversation,
      ANA,
      [
        [],
        [
          async ({ onEdit, hooks }) => {
            onEdit?.('src/cart.tsx');
            hooks.onText?.('Cambio el botón…');
            chat!.interrupt();

            return { ...answered('Cambio el botón…'), ok: false, interrupted: true };
          },
        ],
      ],
      { change: workshop },
    ));

    // Act
    await chat.turn();

    // Assert
    expect(workshop.commits).toEqual([]);
    expect(workshop.dropped).toEqual([{ files: ['src/cart.tsx'], why: 'se detuvo antes del commit' }]);
    const [answer] = await answers(conversation.id);
    expect(answer!.text).toContain('Lo que había cambiado se descartó.');
  });

  it('answers a message in Preguntar apart from one in Cambiar, each with its agent', async () => {
    // Arrange
    const conversation = await newConversation(db);
    await says(db, conversation, ANA, '¿Qué hace el botón?');
    await says(db, conversation, ANA, 'Que diga «Pagar»', 'change');
    const workshop = new FakeWorkshop();
    const { chat, agents } = await serving(db, conversation, ANA, [[async () => answered('Envía el pedido.')], [async () => answered('Listo.')]], {
      change: workshop,
    });

    // Act
    await chat.turn();
    const heldAfterAsk = workshop.held;
    await chat.turn();

    // Assert
    expect(heldAfterAsk).toBe(0);
    expect(workshop.held).toBe(1);
    expect(agents.map((a) => a.choice.mode)).toEqual(['ask', 'change']);
    expect(agents[0]!.asked[0]).not.toContain(CHANGE_TEXT);
    expect(agents[1]!.asked[0]).toContain(CHANGE_TEXT);
  });
});
