import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import { CHECK_STEP, SpecConversation } from '../conversation.js';
import { DIR, FakeAgent, fakeOps, newSession, PROTOTYPE, REPO } from './conversation-helpers.js';
import {
  addMessage,
  claimStart,
  createSession,
  getSession,
  listMessages,
  openSessionOf,
  requestPr,
  SpecTaken,
  updateMessage,
  updateSession,
} from '../store.js';

describe.skipIf(!TEST_DATABASE_URL)("a spec's conversation", () => {
  let db: Db;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });

  afterAll(async () => {
    await drop();
  });

  it('asks for the prototype the agent wrote in its block, and tells the agent how it went in the next turn (#801)', async () => {
    // Arrange
    const session = await createSession(db, newSession());
    await addMessage(db, session, { author: 'ana-dev', text: 'Muéstrame cómo quedaría', status: 'queued' });
    const files = new Set<string>();
    const ops = fakeOps(files);
    const agent = new FakeAgent(
      [
        { reply: 'Pedí el prototipo.\n<!-- ronin:turn {"suggestions": [], "changed": [], "prototype": {"instruction": "La pestaña Por cliente"}} -->' },
        { reply: 'Lo enlacé.\n<!-- ronin:turn {"suggestions": [], "changed": []} -->' },
      ],
      files,
    );
    const conversation = new SpecConversation({ db, session, agent, ops, intro: async () => 'INTRO', quotaWait: async () => null });

    // Act
    await conversation.turn();
    ops.ended.push(PROTOTYPE);
    await addMessage(db, session, { author: 'luis-qa', text: 'Se ve bien', status: 'queued' });
    await conversation.turn();

    // Assert
    expect(ops.asked).toEqual([{ instruction: 'La pestaña Por cliente', by: 'ana-dev' }]);
    expect(agent.asked[0]).not.toContain('El prototipo');
    expect(agent.asked[1]).toContain('El prototipo 1 quedó listo');
    expect(agent.asked[1]).toContain('despues-1.png');
    expect(agent.asked[1]).toContain('cambio.patch');
  });

  it('keeps its questions and what it said between steps apart from its answer (#1219)', async () => {
    // Arrange
    const session = await createSession(db, newSession());
    await addMessage(db, session, { author: 'ana-dev', text: 'Solo con el flag', status: 'queued' });
    const files = new Set<string>();
    const question = {
      header: 'Pago',
      text: '¿Dónde se sugiere el tramo de Pago?',
      why: 'El pago solo existe al final.',
      options: [{ text: 'En el carrito', recommended: true }],
    };
    const reply = `Listo: decisión 10.\n<!-- ronin:turn ${JSON.stringify({ questions: [question], later: 2, changed: [] })} -->`;
    const agent = new FakeAgent([{ reply, said: 'Reviso el flag.' }], files);
    const conversation = new SpecConversation({ db, session, agent, ops: fakeOps(files), intro: async () => 'INTRO', quotaWait: async () => null });

    // Act
    await conversation.turn();

    // Assert
    expect((await listMessages(db, session.id)).at(-1)).toMatchObject({
      text: 'Listo: decisión 10.',
      said: 'Reviso el flag.',
      questions: [question],
      later: 2,
      suggestions: question.options,
    });
  });

  it('says so when another prototype is still being made, or the spec has no app (#801)', async () => {
    // Arrange
    const session = await createSession(db, newSession());
    await addMessage(db, session, { author: 'ana-dev', text: 'Otro prototipo', status: 'queued' });
    const files = new Set<string>();
    const ops = fakeOps(files);
    ops.launch = { busy: 2 };
    const agent = new FakeAgent([{ reply: 'Lo pido.\n<!-- ronin:turn {"suggestions": [], "changed": [], "prototype": {"instruction": "x"}} -->' }], files);
    const conversation = new SpecConversation({ db, session, agent, ops, intro: async () => 'INTRO', quotaWait: async () => null });

    // Act
    await conversation.turn();

    // Assert
    expect((await listMessages(db, session.id)).at(-1)).toMatchObject({
      author: 'ronin',
      status: 'notice',
      text: 'El prototipo 2 todavía se está armando: el siguiente se puede pedir cuando termine.',
    });
  });

  it('allows one session per issue at a time, and a new one once it closes', async () => {
    // Arrange
    const s = newSession();
    const first = await createSession(db, s);

    // Act
    const taken = createSession(db, { ...s, requestedBy: 'luis-qa' });

    // Assert
    await expect(taken).rejects.toEqual(new SpecTaken('ana-dev'));
    await updateSession(db, first.id, { status: 'closed', outcome: 'stopped' });
    const second = await createSession(db, { ...s, requestedBy: 'luis-qa' });
    expect((await openSessionOf(db, REPO, s.issue))?.id).toBe(second.id);
  });

  it('answers every message queued since the last answer in one turn, with the intro the first time', async () => {
    // Arrange
    const session = await createSession(db, newSession());
    await addMessage(db, session, {
      author: 'ana-dev',
      text: 'Empieza por el carrito',
      status: 'queued',
      attachments: [{ name: 'carrito.png', type: 'image/png', size: 3, path: '/data/x/ab-carrito.png' }],
    });
    await addMessage(db, session, { author: 'luis-qa', text: 'Y los cupones', status: 'queued' });
    const files = new Set<string>();
    const agent = new FakeAgent(
      [
        {
          reply:
            'Encontré el carrito.\n<!-- ronin:turn {"suggestions": [{"text": "Sí", "recommended": true}], "changed": [{"file": "spec.md", "section": "R1"}]} -->',
          writes: [`${DIR}/spec.md`],
        },
      ],
      files,
    );
    const conversation = new SpecConversation({ db, session, agent, ops: fakeOps(files), intro: async () => 'INTRO', quotaWait: async () => null });

    // Act
    const outcome = await conversation.turn();

    // Assert
    expect(outcome).toBe('answered');
    expect(agent.asked[0]).toMatch(/^INTRO/);
    expect(agent.asked[0]).toContain('Llegaron 2 mensajes');
    expect(agent.asked[0]).toContain('/home/spec/carrito.png');
    const messages = await listMessages(db, session.id);
    // The answer alone: nobody reads the draft while the conversation goes on (#931).
    expect(messages.map((m) => [m.author, m.status])).toEqual([
      ['ana-dev', 'done'],
      ['luis-qa', 'done'],
      ['ronin', 'done'],
    ]);
    expect(messages[2]).toMatchObject({
      text: 'Encontré el carrito.',
      steps: ['Leyó src/cart.ts'],
      suggestions: [{ text: 'Sí', recommended: true }],
      changed: [{ file: 'spec.md', section: 'R1' }],
    });
    const now = (await getSession(db, session.id))!;
    expect(now.files).toEqual([expect.objectContaining({ path: `${DIR}/spec.md`, changedIn: 3 })]);
    expect(now).toMatchObject({ agentSession: 'agent-session-1', agentMs: 1000 });
  });

  it("tells the agent what was said in the issue's chat: all of it the first time, then what came after its last turn", async () => {
    // Arrange
    const session = await createSession(db, newSession());
    const files = new Set<string>();
    const agent = new FakeAgent([{ reply: 'Listo.' }, { reply: 'Entendido.' }], files);
    const since: Array<string | null> = [];
    const talk = async (from: string | null) => {
      since.push(from);

      return since.length === 1 ? 'ana-dev (desde la preview, en /pedidos):\nEl botón más grande' : null;
    };
    const conversation = new SpecConversation({ db, session, agent, ops: fakeOps(files), intro: async () => 'INTRO', quotaWait: async () => null, talk });

    // Act
    await addMessage(db, session, { author: 'ana-dev', text: 'Empieza', status: 'queued' });
    await conversation.turn();
    await addMessage(db, session, { author: 'ana-dev', text: 'Sigue', status: 'queued' });
    await conversation.turn();

    // Assert
    expect(since).toEqual([null, expect.any(String)]);
    expect(agent.asked[0]).toContain('<CHAT>\nana-dev (desde la preview, en /pedidos):\nEl botón más grande\n</CHAT>');
    expect(agent.asked[1]).not.toContain('<CHAT>');
  });

  it('throws away what the agent writes outside the spec folder, and tells it with the next turn', async () => {
    // Arrange
    const session = await createSession(db, newSession());
    const files = new Set<string>();
    const ops = fakeOps(files);
    const agent = new FakeAgent([{ reply: 'Cambié el carrito.', writes: [`${DIR}/spec.md`, 'src/cart.ts'] }, { reply: 'Entendido.' }], files);
    const conversation = new SpecConversation({ db, session, agent, ops, intro: async () => 'INTRO', quotaWait: async () => null });
    await addMessage(db, session, { author: 'ana-dev', text: 'Arregla el carrito', status: 'queued' });

    // Act
    await conversation.turn();
    await addMessage(db, session, { author: 'ana-dev', text: '¿Y?', status: 'queued' });
    await conversation.turn();

    // Assert
    expect(ops.restored).toEqual(['src/cart.ts']);
    expect([...files]).toEqual([`${DIR}/spec.md`]);
    expect(agent.asked[1]).toContain('Se descartó lo que escribiste fuera de la carpeta del spec: src/cart.ts.');
  });

  it('asks the reader only when the pull request is asked for, never while it talks (#931)', async () => {
    // Arrange
    const session = await createSession(db, newSession());
    const files = new Set<string>();
    const ops = fakeOps(files);
    const reads: string[][] = [];
    ops.review = async (earlier: string[]) => {
      reads.push(earlier);
      return 'Nada que objetar.';
    };
    const ready = (text: string) => `${text}\n<!-- ronin:turn {"suggestions": [], "changed": [], "ready": true, "title": "Descuentos"} -->`;
    const agent = new FakeAgent(
      [{ reply: 'Dejé el primer borrador.', writes: [`${DIR}/spec.md`] }, { reply: ready('No queda nada que decidir.') }, { reply: ready('Revisado.') }],
      files,
    );
    const conversation = new SpecConversation({ db, session, agent, ops, intro: async () => 'INTRO', quotaWait: async () => null });
    await addMessage(db, session, { author: 'ana-dev', text: 'Descuentos por volumen', status: 'queued' });

    // Act
    await conversation.turn();
    await addMessage(db, session, { author: 'ana-dev', text: 'No se acumula', status: 'queued' });
    await conversation.turn();
    const talking = reads.length;
    await requestPr(db, session.id, 'luis-qa');
    await conversation.turn();

    // Assert
    expect(talking).toBe(0);
    expect(reads).toEqual([[]]);
    expect(agent.asked[2]).toMatch(/^luis-qa pidió abrir el pull request del spec/);
    expect(ops.opened).toHaveLength(1);
  });

  it('gives the reader what the earlier checks answered, so it only says what is new', async () => {
    // Arrange
    const session = await createSession(db, newSession());
    const n = await addMessage(db, session, { author: 'ronin', text: 'Arreglé el redondeo de R2.', status: 'done' });
    await updateMessage(db, session, n, { steps: [CHECK_STEP] });
    await requestPr(db, session.id, 'luis-qa');
    const files = new Set<string>([`${DIR}/spec.md`]);
    const ops = fakeOps(files);
    const reads: string[][] = [];
    ops.review = async (earlier: string[]) => {
      reads.push(earlier);
      return 'Nada que objetar.';
    };
    const agent = new FakeAgent([{ reply: 'Revisado.\n<!-- ronin:turn {"suggestions": [], "changed": [], "ready": true} -->' }], files);
    const conversation = new SpecConversation({ db, session, agent, ops, intro: async () => 'INTRO', quotaWait: async () => null });

    // Act
    await conversation.turn();

    // Assert
    expect(reads).toEqual([['Arreglé el redondeo de R2.']]);
  });

  it('keeps the messages queued without quota, and says until when once', async () => {
    // Arrange
    const session = await createSession(db, newSession());
    await addMessage(db, session, { author: 'ana-dev', text: 'Hola', status: 'queued' });
    const files = new Set<string>();
    const agent = new FakeAgent([], files);
    const conversation = new SpecConversation({
      db,
      session,
      agent,
      ops: fakeOps(files),
      intro: async () => 'INTRO',
      quotaWait: async () => 'hoy a las 15:00',
    });

    // Act
    const first = await conversation.turn();
    const second = await conversation.turn();

    // Assert
    expect([first, second]).toEqual(['quota', 'quota']);
    expect(agent.asked).toEqual([]);
    const messages = await listMessages(db, session.id);
    expect(messages.map((m) => [m.author, m.status])).toEqual([
      ['ana-dev', 'queued'],
      ['ronin', 'notice'],
    ]);
    expect(messages[1]!.text).toBe('Sin cuota del agente: el mensaje espera y ronin responde hoy a las 15:00.');
  });

  it("resumes the agent's session in a new process: no intro, and what was left taken goes again", async () => {
    // Arrange
    const session = await createSession(db, newSession());
    await addMessage(db, session, { author: 'ana-dev', text: 'Sigue', status: 'taken' });
    await addMessage(db, session, { author: 'ronin', text: '', status: 'working' });
    await updateSession(db, session.id, { agentSession: 'agent-session-0' });
    const resumed = (await getSession(db, session.id))!;
    const files = new Set<string>();
    const agent = new FakeAgent([{ reply: 'Sigo.' }], files);
    const conversation = new SpecConversation({ db, session: resumed, agent, ops: fakeOps(files), intro: async () => 'INTRO', quotaWait: async () => null });

    // Act
    await conversation.recover();
    const outcome = await conversation.turn();

    // Assert
    expect(outcome).toBe('answered');
    expect(agent.asked[0]).not.toContain('INTRO');
    expect(agent.asked[0]).toContain('Retomas la conversación');
    expect((await listMessages(db, session.id)).map((m) => m.status)).toEqual(['done', 'failed', 'done']);
  });

  it('says a check an earlier process left cut was cut, and asks for the pull request again', async () => {
    // Arrange
    const session = await createSession(db, newSession());
    await requestPr(db, session.id, 'luis-qa');
    await updateSession(db, session.id, { prState: 'opening' });
    const n = await addMessage(db, session, { author: 'ronin', text: '', status: 'working' });
    await updateMessage(db, session, n, { steps: [CHECK_STEP] });
    const files = new Set<string>([`${DIR}/spec.md`]);
    const agent = new FakeAgent([{ reply: 'Revisado.\n<!-- ronin:turn {"suggestions": [], "changed": [], "ready": true} -->' }], files);
    const ops = fakeOps(files);
    const conversation = new SpecConversation({ db, session, agent, ops, intro: async () => 'INTRO', quotaWait: async () => null });

    // Act
    await conversation.recover();
    const outcome = await conversation.turn();

    // Assert
    expect(outcome).toBe('answered');
    expect(agent.asked[0]).toContain('luis-qa pidió abrir el pull request del spec');
    expect((await listMessages(db, session.id))[0]).toMatchObject({
      status: 'failed',
      text: 'La revisión se cortó porque ronin se reinició: vuelve a empezar.',
    });
    expect(ops.opened).toHaveLength(1);
  });

  it('gives an answer that fails as failed, and leaves the messages answered', async () => {
    // Arrange
    const session = await createSession(db, newSession());
    await addMessage(db, session, { author: 'ana-dev', text: 'Hola', status: 'queued' });
    const files = new Set<string>();
    const agent = new FakeAgent([{ reply: 'claude terminó (código 1)', ok: false }], files);
    const conversation = new SpecConversation({ db, session, agent, ops: fakeOps(files), intro: async () => 'INTRO', quotaWait: async () => null });

    // Act
    const outcome = await conversation.turn();

    // Assert
    expect(outcome).toBe('failed');
    const [mine, ronin] = await listMessages(db, session.id);
    expect(mine!.status).toBe('done');
    expect(ronin).toMatchObject({ status: 'failed', text: expect.stringContaining('No se pudo responder: claude terminó (código 1).') });
  });

  it('opens the pull request someone asked for once the check finds nothing to decide, with the decisions in its description', async () => {
    // Arrange
    const session = await createSession(db, newSession());
    await requestPr(db, session.id, 'luis-qa');
    const files = new Set<string>([`${DIR}/spec.md`]);
    const ops = fakeOps(files);
    const agent = new FakeAgent(
      [
        {
          reply:
            'Agregué el redondeo a R2.\n<!-- ronin:turn {"suggestions": [], "changed": [{"file": "spec.md", "section": "R2"}], "ready": true, "title": "Descuentos por volumen en el carrito"} -->',
        },
      ],
      files,
    );
    const conversation = new SpecConversation({ db, session, agent, ops, intro: async () => 'INTRO', quotaWait: async () => null });

    // Act
    const outcome = await conversation.turn();

    // Assert
    expect(outcome).toBe('answered');
    expect(agent.asked[0]).toContain('luis-qa pidió abrir el pull request del spec');
    expect(agent.asked[0]).toContain('[menor] R2 no dice el redondeo.');
    expect(ops.pushed).toEqual(['docs(spec): Descuentos por volumen en el carrito']);
    expect(ops.opened[0]!.title).toBe('Descuentos por volumen en el carrito');
    expect(ops.opened[0]!.body).toContain('Hoy no hay descuentos.');
    expect(ops.opened[0]!.body).toContain('## Decisiones\n\n- ¿Por cliente? → Sí. — ana-dev');
    expect(ops.opened[0]!.body).not.toContain('Preguntas abiertas');
    expect(ops.opened[0]!.body).not.toContain('## Prototipo');
    expect(await getSession(db, session.id)).toMatchObject({ prNumber: 212, prState: 'open', headSha: 'sha1' });
    expect((await listMessages(db, session.id)).at(-1)?.text).toContain('luis-qa abrió el pull request #212 (draft)');
  });

  it('opens the pull request all the same when the check leaves something to decide, and asks it', async () => {
    // Arrange
    const session = await createSession(db, newSession());
    await requestPr(db, session.id, 'luis-qa');
    const files = new Set<string>();
    const ops = fakeOps(files);
    const agent = new FakeAgent(
      [{ reply: '¿El descuento se acumula con los cupones?\n<!-- ronin:turn {"suggestions": ["Sí", "No"], "changed": [], "ready": false} -->' }],
      files,
    );
    const conversation = new SpecConversation({ db, session, agent, ops, intro: async () => 'INTRO', quotaWait: async () => null });

    // Act
    await conversation.turn();

    // Assert
    expect(ops.opened).toHaveLength(1);
    expect(await getSession(db, session.id)).toMatchObject({ prNumber: 212, prState: 'open' });
    expect((await listMessages(db, session.id)).at(-2)).toMatchObject({
      text: '¿El descuento se acumula con los cupones?',
      suggestions: [{ text: 'Sí' }, { text: 'No' }],
    });
  });

  it('with the pull request open, starts each turn from the branch and pushes what the answer changed', async () => {
    // Arrange
    const session = await createSession(db, newSession());
    await updateSession(db, session.id, { prNumber: 212, prState: 'open', headSha: 'sha0' });
    await addMessage(db, session, { author: 'ana-dev', text: 'Agrega el riesgo de la app vieja', status: 'queued' });
    const files = new Set<string>();
    const ops = fakeOps(files);
    const agent = new FakeAgent(
      [{ reply: 'Agregado.\n<!-- ronin:turn {"suggestions": [], "changed": [{"file": "design.md", "section": "Riesgos"}]} -->', writes: [`${DIR}/design.md`] }],
      files,
    );
    const conversation = new SpecConversation({ db, session, agent, ops, intro: async () => 'INTRO', quotaWait: async () => null });

    // Act
    await conversation.turn();

    // Assert
    expect(ops.synced).toBe(1);
    expect(agent.asked[0]).toContain('El pull request del spec ya está abierto, #212');
    expect(ops.pushed).toEqual(['docs(spec): Riesgos']);
    expect((await getSession(db, session.id))?.headSha).toBe('sha1');
    expect((await listMessages(db, session.id)).at(-1)?.text).toBe('Commit sha1 en el pull request #212.');
  });

  it('in the specs git, keeps each answer that changed the spec as a commit of its branch, with no pull request (#1141)', async () => {
    // Arrange
    const session = await createSession(db, newSession({ specRepo: '7' }));
    await addMessage(db, session, { author: 'ana-dev', text: 'Agrega el riesgo de la app vieja', status: 'queued' });
    await addMessage(db, session, { author: 'ana-dev', text: '¿Y el redondeo?', status: 'queued' });
    const files = new Set<string>();
    const ops = fakeOps(files);
    const agent = new FakeAgent(
      [
        { reply: 'Agregado.\n<!-- ronin:turn {"suggestions": [], "changed": [{"file": "design.md", "section": "Riesgos"}]} -->', writes: [`${DIR}/design.md`] },
        { reply: 'Hacia arriba.\n<!-- ronin:turn {"suggestions": [], "changed": []} -->' },
      ],
      files,
    );
    const conversation = new SpecConversation({ db, session, agent, ops, intro: async () => 'INTRO', quotaWait: async () => null });

    // Act
    await conversation.turn();
    await addMessage(db, session, { author: 'ana-dev', text: '¿Y el redondeo?', status: 'queued' });
    await conversation.turn();

    // Assert
    expect(ops.synced).toBe(0);
    expect(ops.pushed).toEqual(['Riesgos']);
    expect((await getSession(db, session.id))?.headSha).toBe('sha1');
    expect(agent.asked.join('\n')).not.toContain('pull request');
    expect((await listMessages(db, session.id)).filter((m) => m.status === 'notice')).toEqual([]);
  });

  it('lets one caller start the process of an idle session, or of an open one whose process is gone', async () => {
    // Arrange
    const idle = await createSession(db, newSession());
    await updateSession(db, idle.id, { status: 'idle' });
    const open = await createSession(db, newSession());
    await updateSession(db, open.id, { status: 'open', pid: 999_999 });

    // Act
    const claims = await Promise.all([claimStart(db, idle.id, { status: 'idle' }), claimStart(db, idle.id, { status: 'idle' })]);
    const gone = await claimStart(db, open.id, { status: 'open', pid: 999_999 });
    const stale = await claimStart(db, open.id, { status: 'open', pid: 999_999 });

    // Assert
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect([gone, stale]).toEqual([true, false]);
    expect((await getSession(db, open.id))?.status).toBe('starting');
  });
});
