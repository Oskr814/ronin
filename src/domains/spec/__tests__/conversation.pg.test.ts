import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import type { TurnResult } from '@platform/integrations/contract/agent.js';
import { CHECK_STEP, SpecConversation, type SpecAgent } from '../conversation.js';
import type { SpecOps, SpecPrototype } from '../types.js';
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
  type NewSession,
} from '../store.js';

const REPO = 'northwind/shoppingcart';
const DIR = 'docs/ronin/specs/2026-11-24-descuentos';

let next = 1;
const newSession = (over: Partial<NewSession> = {}): NewSession => {
  const n = next++;
  return {
    repo: REPO,
    issue: String(n),
    issueNumber: n,
    issueKey: `${REPO}#${n}`,
    workId: null,
    item: `${REPO}#${n}`,
    appName: 'webapp',
    requestedBy: 'ana-dev',
    branch: `ronin/${n}/spec`,
    specDir: DIR,
    ...over,
  };
};

// An agent that answers what it's told to, and writes what it's told to
// into a checkout of paths.
class FakeAgent implements SpecAgent {
  busy = false;
  sessionId: string | null = 'agent-session-1';
  asked: string[] = [];
  constructor(
    private readonly answers: Array<{ reply: string; ok?: boolean; writes?: string[] }>,
    private readonly files: Set<string>,
  ) {}

  async ask(text: string, onStep: (line: string) => void): Promise<TurnResult> {
    this.asked.push(text);
    const a = this.answers.shift() ?? { reply: 'Listo.' };
    onStep('Leyó src/cart.ts');
    for (const path of a.writes ?? []) this.files.add(path);

    return { ok: a.ok ?? true, reply: a.reply, costUsd: 0.25, durationMs: 1000, interrupted: false };
  }
}

// The checkout as a set of paths: a photo is the list of them. What it
// pushed and opened, kept to look at.
type FakeOps = SpecOps & {
  restored: string[];
  pushed: string[];
  opened: Array<{ title: string; body: string }>;
  synced: number;
  // The prototypes asked for, what asking answers, the ones to tell and the last one out (#801).
  asked: Array<{ instruction: string; by: string }>;
  launch: { n: number } | { busy: number } | { noApp: true };
  ended: SpecPrototype[];
  last: SpecPrototype | null;
};

function fakeOps(files: Set<string>): FakeOps {
  const restored: string[] = [];
  const pushed: string[] = [];
  const opened: Array<{ title: string; body: string }> = [];
  const ops = {
    restored,
    pushed,
    opened,
    synced: 0,
    asked: [] as Array<{ instruction: string; by: string }>,
    launch: { n: 1 } as FakeOps['launch'],
    ended: [] as SpecPrototype[],
    last: null as SpecPrototype | null,
    prototype: async (input: { instruction: string; by: string }) => {
      ops.asked.push(input);
      return ops.launch;
    },
    untold: async () => ops.ended.splice(0),
    lastPrototype: async () => ops.last,
    read: async (file: string) =>
      file === 'spec.md'
        ? '# Descuentos por volumen\n\n## El problema\n\nHoy no hay descuentos.\n\nMás texto.\n\n## Decisiones\n\n- ¿Por cliente? → Sí. — ana-dev\n\n## Preguntas abiertas\n\nNinguna.'
        : '',
    exclusive: <T>(fn: () => Promise<T>) => fn(),
    sync: async () => {
      ops.synced++;
    },
    publish: async (message: string) => {
      pushed.push(message);
      return `sha${pushed.length}`;
    },
    review: async () => '[menor] R2 no dice el redondeo.',
    openPr: async (input: { title: string; body: string }) => {
      opened.push(input);
      return { number: 212, url: 'https://github.com/northwind/shoppingcart/pull/212' };
    },
    snapshot: async () => [...files].sort().join('|'),
    changedPaths: async (from: string, to: string) => {
      const a = new Set(from.split('|').filter(Boolean));
      return to.split('|').filter((p) => p && !a.has(p));
    },
    restore: async (_tree: string, paths: string[]) => {
      for (const p of paths) files.delete(p);
      restored.push(...paths);
    },
    draft: async (_tree: string, changedIn: Map<string, number>) =>
      [...files]
        .filter((p) => p.startsWith(`${DIR}/`))
        .map((path) => ({ path, status: 'added', additions: 1, deletions: 0, patch: '', changedIn: changedIn.get(path) ?? null })),
    hand: async (messages: Array<{ attachments: Array<{ path: string; name: string }> }>) =>
      new Map(messages.flatMap((m) => m.attachments.map((a) => [a.path, `/home/spec/${a.name}`] as const))),
  };

  return ops as FakeOps;
}

const PROTOTYPE: SpecPrototype = {
  n: 1,
  fromN: null,
  instruction: 'La pestaña Por cliente con el total de catálogos',
  requestedBy: 'ana-dev',
  status: 'done',
  message: 'El total va junto al filtro.',
  summary: 'Agrega el total en CustomersTab.tsx.',
  shots: [
    { kind: 'antes', url: 'https://github.com/northwind/shoppingcart/blob/abc/specs/1/antes-1.png?raw=true', viewport: 'desktop' },
    { kind: 'despues', url: 'https://github.com/northwind/shoppingcart/blob/abc/specs/1/despues-1.png?raw=true', note: 'El total', viewport: 'desktop' },
  ],
  patch: 'diff --git a/x b/x',
  patchUrl: 'https://github.com/northwind/shoppingcart/blob/abc/specs/1/cambio.patch',
  error: null,
  told: false,
  createdAt: new Date().toISOString(),
  endedAt: new Date().toISOString(),
};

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
    // The answer, and the read of its first draft.
    expect(messages.map((m) => [m.author, m.status])).toEqual([
      ['ana-dev', 'done'],
      ['luis-qa', 'done'],
      ['ronin', 'done'],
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
    // Each answer is a process of its own (#841): the session's cost is the sum of theirs.
    expect(now).toMatchObject({ agentSession: 'agent-session-1', costUsd: 0.5, agentMs: 2000 });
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
    // asked[1] is the read of the first draft: the next turn is the one told.
    expect(agent.asked[1]).toMatch(/^Terminaste el primer borrador/);
    expect(agent.asked[2]).toContain('Se descartó lo que escribiste fuera de la carpeta del spec: src/cart.ts.');
  });

  it('has the first draft read right away, and the decisions asked all together, once', async () => {
    // Arrange
    const session = await createSession(db, newSession());
    const files = new Set<string>();
    const ops = fakeOps(files);
    const reads: string[][] = [];
    ops.review = async (earlier: string[]) => {
      reads.push(earlier);
      return '[decisión] ¿El descuento se acumula con los cupones?';
    };
    const agent = new FakeAgent(
      [
        { reply: 'Dejé el primer borrador.', writes: [`${DIR}/spec.md`] },
        { reply: 'Revisé el borrador. 1. ¿El descuento se acumula con los cupones?\n<!-- ronin:turn {"suggestions": [], "changed": [], "ready": false} -->' },
        { reply: 'Anotado.', writes: [`${DIR}/design.md`] },
      ],
      files,
    );
    const conversation = new SpecConversation({ db, session, agent, ops, intro: async () => 'INTRO', quotaWait: async () => null });
    await addMessage(db, session, { author: 'ana-dev', text: 'Descuentos por volumen', status: 'queued' });

    // Act
    await conversation.turn();
    await addMessage(db, session, { author: 'ana-dev', text: 'No se acumula', status: 'queued' });
    await conversation.turn();

    // Assert
    expect(agent.asked).toHaveLength(3);
    expect(agent.asked[1]).toMatch(/^Terminaste el primer borrador/);
    expect(agent.asked[1]).toContain('pregúntalas todas juntas');
    expect(agent.asked[1]).toContain('[decisión] ¿El descuento se acumula con los cupones?');
    expect(reads).toEqual([[]]);
  });

  it('gives the reader what the earlier checks answered, so it only says what is new', async () => {
    // Arrange
    const session = await createSession(db, newSession());
    const files = new Set<string>([`${DIR}/spec.md`]);
    const ops = fakeOps(files);
    const reads: string[][] = [];
    ops.review = async (earlier: string[]) => {
      reads.push(earlier);
      return 'Nada que objetar.';
    };
    const ready = (text: string) => `${text}\n<!-- ronin:turn {"suggestions": [], "changed": [], "ready": true} -->`;
    const agent = new FakeAgent(
      [
        { reply: ready('Listo.') },
        { reply: ready('Revisé el spec: arreglé el redondeo de R2.') },
        { reply: ready('Agregué el tope.'), writes: [`${DIR}/design.md`] },
        { reply: ready('Revisé el spec: nada nuevo.') },
      ],
      files,
    );
    const conversation = new SpecConversation({ db, session, agent, ops, intro: async () => 'INTRO', quotaWait: async () => null });

    // Act
    await addMessage(db, session, { author: 'ana-dev', text: 'Por cliente.', status: 'queued' });
    await conversation.turn();
    await addMessage(db, session, { author: 'ana-dev', text: 'Con tope.', status: 'queued' });
    await conversation.turn();

    // Assert
    expect(reads).toEqual([[], ['Revisé el spec: arreglé el redondeo de R2.']]);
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

  it('runs again a check an earlier process left cut, and says the cut one was cut', async () => {
    // Arrange
    const session = await createSession(db, newSession());
    const n = await addMessage(db, session, { author: 'ronin', text: '', status: 'working' });
    await updateMessage(db, session, n, { steps: [CHECK_STEP] });
    const files = new Set<string>();
    const agent = new FakeAgent([{ reply: 'Revisado.\n<!-- ronin:turn {"suggestions": [], "changed": [], "ready": true} -->' }], files);
    const conversation = new SpecConversation({ db, session, agent, ops: fakeOps(files), intro: async () => 'INTRO', quotaWait: async () => null });

    // Act
    await conversation.recover();
    const outcome = await conversation.turn();

    // Assert
    expect(outcome).toBe('answered');
    expect(agent.asked[0]).toContain('Dijiste que no queda nada importante que decidir');
    expect((await listMessages(db, session.id)).map((m) => [m.status, m.text])).toEqual([
      ['failed', 'La revisión se cortó porque ronin se reinició: vuelve a empezar.'],
      ['done', 'Revisado.'],
    ]);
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

  it('checks the spec as soon as the agent says nothing is left, and opens the pull request asked after it without checking again', async () => {
    // Arrange
    const session = await createSession(db, newSession());
    await addMessage(db, session, { author: 'ana-dev', text: 'Por cliente.', status: 'queued' });
    const files = new Set<string>([`${DIR}/spec.md`]);
    const ops = fakeOps(files);
    const agent = new FakeAgent(
      [
        { reply: 'Listo: por cliente. No queda nada importante que decidir.\n<!-- ronin:turn {"suggestions": [], "changed": [], "ready": true} -->' },
        {
          reply:
            'Revisé que no falte nada para implementarlo: agregué el redondeo a R2. El spec está listo para abrir el pull request.\n<!-- ronin:turn {"suggestions": [], "changed": [], "ready": true, "title": "Descuentos por cliente"} -->',
        },
      ],
      files,
    );
    const conversation = new SpecConversation({ db, session, agent, ops, intro: async () => 'INTRO', quotaWait: async () => null });

    // Act
    await conversation.turn();
    await requestPr(db, session.id, 'luis-qa');
    await conversation.turn();

    // Assert
    expect(agent.asked).toHaveLength(2);
    expect(agent.asked[1]).toContain('Dijiste que no queda nada importante que decidir');
    expect(agent.asked[1]).toContain('[menor] R2 no dice el redondeo.');
    expect(ops.opened[0]!.title).toBe('Descuentos por cliente');
    expect(await getSession(db, session.id)).toMatchObject({ prNumber: 212, prState: 'open' });
  });

  it('checks again a spec that changed since its last check, when the pull request is asked for', async () => {
    // Arrange
    const session = await createSession(db, newSession());
    await addMessage(db, session, { author: 'ana-dev', text: 'Por cliente.', status: 'queued' });
    const files = new Set<string>([`${DIR}/spec.md`]);
    const ops = fakeOps(files);
    const ready = '\n<!-- ronin:turn {"suggestions": [], "changed": [], "ready": true} -->';
    const agent = new FakeAgent(
      [
        { reply: `Listo.${ready}` },
        { reply: `Revisé que no falte nada para implementarlo.${ready}` },
        { reply: 'Agregué el tope.\n<!-- ronin:turn {"suggestions": [], "changed": [{"file": "spec.md", "section": "R3"}]} -->', writes: [`${DIR}/design.md`] },
        {
          reply: 'Queda un punto abierto: el tope.\n<!-- ronin:turn {"suggestions": [], "changed": [], "ready": false, "title": "Descuentos por cliente"} -->',
        },
      ],
      files,
    );
    const conversation = new SpecConversation({ db, session, agent, ops, intro: async () => 'INTRO', quotaWait: async () => null });
    await conversation.turn();
    await addMessage(db, session, { author: 'ana-dev', text: 'Con un tope del 20 %.', status: 'queued' });
    await conversation.turn();

    // Act
    await requestPr(db, session.id, 'luis-qa');
    await conversation.turn();

    // Assert
    expect(agent.asked).toHaveLength(4);
    expect(agent.asked[3]).toContain('luis-qa pidió abrir el pull request del spec');
    expect(agent.asked[3]).toContain('quede o no algo por decidir');
    expect(ops.opened[0]!.title).toBe('Descuentos por cliente');
    expect(await getSession(db, session.id)).toMatchObject({ prNumber: 212, prState: 'open' });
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
