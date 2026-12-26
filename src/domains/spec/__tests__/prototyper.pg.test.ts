import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { TurnResult } from '@platform/integrations/contract/agent.js';
import { createSession, getSession } from '../store.js';
import { createPrototype, getPrototype, savePrototypeVersion } from '../prototypes.js';
import { addAsk, listAsks, takeUntoldAsks } from '../prototype-asks.js';
import { SpecPrototyper, type PrototypeAgent } from '../prototyper.js';
import { newSession } from './conversation-helpers.js';

// A spec's prototype in HTML (#931): written by an agent of the spec's
// process in the spec's folder, kept as a version for the dashboard.

const answered = (reply: string): TurnResult => ({ ok: true, reply, durationMs: 3000, interrupted: false });

describe.skipIf(!TEST_DATABASE_URL)("a spec's prototypes in HTML", () => {
  let db: Db;
  let drop: () => Promise<void>;
  let root: string;
  // Each test's checkout.
  let dir: string;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
    root = await mkdtemp(join(tmpdir(), 'ronin-prototyper-'));
  });

  afterAll(async () => {
    await drop();
    await rm(root, { recursive: true, force: true });
  });

  // An agent that writes what each turn says, where it says.
  function agentWriting(turns: Array<{ write?: Record<string, string>; reply: string; ok?: boolean }>) {
    const asked: string[] = [];
    const agent: PrototypeAgent = {
      ask: async (text) => {
        asked.push(text);
        const turn = turns.shift()!;
        for (const [path, html] of Object.entries(turn.write ?? {})) {
          await mkdir(dirname(join(dir, path)), { recursive: true });
          await writeFile(join(dir, path), html);
        }

        return turn.ok === false ? { ...answered(turn.reply), ok: false } : answered(turn.reply);
      },
      stop: async () => {},
    };

    return { agent, asked };
  }

  async function prototyper(agent: PrototypeAgent, opts: { design?: boolean } = {}) {
    const session = await createSession(db, newSession());
    dir = await mkdtemp(join(root, 'checkout-'));
    const notices: string[] = [];
    // Since when it asked what was said, each time.
    const since: Array<string | null> = [];
    const restored: string[][] = [];
    if (opts.design) await writeFile(join(dir, 'DESIGN.md'), '# Diseño');
    const made = new SpecPrototyper({
      db,
      session,
      dir,
      agent,
      ops: {
        snapshot: async () => 'tree',
        changedPaths: async () => ['src/app.css', `${session.specDir}/assets/prototipo-1.html`],
        restore: async (_tree, paths) => void restored.push(paths),
      },
      appPath: 'web',
      notice: async (text) => void notices.push(text),
      talk: async (from) => {
        since.push(from);

        return from === null ? 'luis-qa:\nEl total va arriba' : null;
      },
    });

    return { session, made, notices, restored, since };
  }

  it('writes a new one after the design guide, keeps it as its first version, and puts back what it wrote outside the spec', async () => {
    // Arrange
    const { agent } = agentWriting([]);
    const { session, made, notices, restored } = await prototyper(agent, { design: true });
    const file = `${session.specDir}/assets/prototipo-1.html`;
    const turns = agentWriting([{ write: { [file]: '<main>Por cliente</main>' }, reply: 'La pestaña Por cliente, con el total.' }]);
    Object.assign(agent, turns.agent);
    const p = await createPrototype(db, session, { instruction: 'La pestaña Por cliente', requestedBy: 'ana-dev' });

    // Act
    made.request(p.n);
    await made.idle();

    // Assert
    expect(turns.asked[0]).toContain('Usa la skill ronin:spec-prototype. Escribe el prototipo 1');
    expect(turns.asked[0]).toContain('Sigue la guía de diseño de la aplicación, DESIGN.md');
    expect(turns.asked[0]).toContain('<<<PEDIDO\nLa pestaña Por cliente\nPEDIDO>>>');
    expect(await getPrototype(db, session.id, 1)).toMatchObject({
      status: 'done',
      version: 1,
      html: '<main>Por cliente</main>',
      message: 'La pestaña Por cliente, con el total.',
      error: null,
    });
    expect(restored).toEqual([['src/app.css']]);
    expect(notices).toEqual([]);
  });

  it('changes one by its next version, and keeps the last one when a change does not come out', async () => {
    // Arrange
    const { agent } = agentWriting([]);
    const { session, made, notices } = await prototyper(agent);
    const file = `${session.specDir}/assets/prototipo-1.html`;
    const turns = agentWriting([
      { write: { [file]: '<main>uno</main>' }, reply: 'Uno.' },
      { write: { [file]: '<main class="verde">uno</main>' }, reply: 'En verde.' },
      { reply: 'claude terminó (código 1)', ok: false },
    ]);
    Object.assign(agent, turns.agent);

    // Act
    made.request((await createPrototype(db, session, { instruction: 'Uno', requestedBy: 'ana-dev' })).n);
    await made.idle();
    made.request((await createPrototype(db, session, { instruction: 'En verde', requestedBy: 'ana-dev', of: 1 })).n);
    await made.idle();
    made.request((await createPrototype(db, session, { instruction: 'Más grande', requestedBy: 'ana-dev', of: 1 })).n);
    await made.idle();

    // Assert
    expect(turns.asked[1]).toContain('Cambia el prototipo 1');
    expect(turns.asked[1]).toContain('va por la versión 1');
    expect(turns.asked[0]).toContain('La aplicación no tiene un DESIGN.md: lee su CSS (en web/)');
    expect(notices).toEqual(['La aplicación no tiene un DESIGN.md: el prototipo sigue su CSS. Con uno, sale más rápido y más parecido.']);
    expect(await getPrototype(db, session.id, 1)).toMatchObject({
      status: 'done',
      version: 2,
      html: '<main class="verde">uno</main>',
      error: 'claude terminó (código 1)',
    });
    expect((await getSession(db, session.id))?.id).toBe(session.id);
  });

  it('says a new one did not come out when the agent wrote no page', async () => {
    // Arrange
    const { agent } = agentWriting([{ reply: 'Listo.' }]);
    const { session, made } = await prototyper(agent, { design: true });
    const p = await createPrototype(db, session, { instruction: 'Otra', requestedBy: 'ana-dev' });

    // Act
    made.request(p.n);
    await made.idle();

    // Assert
    expect(await getPrototype(db, session.id, p.n)).toMatchObject({
      status: 'failed',
      version: 0,
      error: `no escribió ${session.specDir}/assets/prototipo-${p.n}.html`,
    });
  });

  it('makes no version of a change that left the page as it was, and says why', async () => {
    // Arrange
    const { agent } = agentWriting([]);
    const { session, made, notices } = await prototyper(agent, { design: true });
    const turns = agentWriting([
      { write: { [`${session.specDir}/assets/prototipo-1.html`]: '<main>uno</main>' }, reply: 'El rojo es de los errores. ¿Lo hago igual?' },
    ]);
    Object.assign(agent, turns.agent);
    const p = await createPrototype(db, session, { instruction: 'La lista', requestedBy: 'ana-dev' });
    await savePrototypeVersion(db, session, p.n, { html: '<main>uno</main>', message: null });
    await addAsk(db, session, { n: p.n, author: 'ana-dev', text: 'El total en rojo', pick: null });

    // Act
    made.takeAsks();
    await made.idle();

    // Assert
    expect(await getPrototype(db, session.id, p.n)).toMatchObject({ status: 'done', version: 1, html: '<main>uno</main>', error: null });
    expect((await listAsks(db, session.id)).map((a) => [a.status, a.version, a.reply])).toEqual([['done', null, 'El rojo es de los errores. ¿Lo hago igual?']]);
    expect(notices).toEqual([]);
  });

  it('makes the changes asked live in order, each a version, knowing what was said before, and the spec agent hears of them', async () => {
    // Arrange
    const { agent } = agentWriting([]);
    const { session, made, notices, since } = await prototyper(agent, { design: true });
    const file = `${session.specDir}/assets/prototipo-1.html`;
    const turns = agentWriting([
      { write: { [file]: '<main><b class="azul">Total</b></main>' }, reply: 'El total en azul.' },
      { write: { [file]: '<main><b class="azul grande">Total</b></main>' }, reply: 'Más grande.' },
    ]);
    Object.assign(agent, turns.agent);
    const p = await createPrototype(db, session, { instruction: 'La lista', requestedBy: 'ana-dev' });
    await savePrototypeVersion(db, session, p.n, { html: '<main><b>Total</b></main>', message: null });
    await addAsk(db, session, { n: p.n, author: 'ana-dev', text: 'El total en azul', pick: { label: '<b> «Total»', selector: 'main > b' } });
    await addAsk(db, session, { n: p.n, author: 'ana-dev', text: 'Más grande', pick: null });

    // Act
    made.takeAsks();
    await made.idle();

    // Assert
    expect(turns.asked[0]).toContain('Cambia el prototipo 1');
    expect(turns.asked[0]).toContain('El total en azul\n\nSeñaló en la página: <b> «Total» (main > b).');
    expect(await getPrototype(db, session.id, p.n)).toMatchObject({ version: 3, html: '<main><b class="azul grande">Total</b></main>' });
    expect((await listAsks(db, session.id)).map((a) => [a.status, a.version, a.reply])).toEqual([
      ['done', 2, 'El total en azul.'],
      ['done', 3, 'Más grande.'],
    ]);
    // The second one only hears what came after the first.
    expect(turns.asked[0]).toContain('luis-qa:\nEl total va arriba');
    expect(turns.asked[1]).not.toContain('luis-qa');
    expect(since).toEqual([null, expect.any(String)]);
    expect(notices).toEqual([]);
    expect(await takeUntoldAsks(db, session.id)).toEqual([
      {
        n: p.n,
        asks: [
          { author: 'ana-dev', text: 'El total en azul', reply: 'El total en azul.' },
          { author: 'ana-dev', text: 'Más grande', reply: 'Más grande.' },
        ],
      },
    ]);
    expect(await takeUntoldAsks(db, session.id)).toEqual([]);
  });
});
