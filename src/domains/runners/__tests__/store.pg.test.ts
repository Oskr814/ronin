import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { LOST_MS } from '@platform/runners/protocol.js';
import { addRunner, askInstall, beatRunner, joinRunner, listRunners, pauseFromMachine, pauseRunner, removeRunner, renewCode } from '../store.js';

// The machines of a workspace (#1340), against a real Postgres. Invented
// data: the workspaces Tienda and Contoso.

const MACHINE = { cores: 8, cpu: 0.25, memUsedBytes: 4e9, memTotalBytes: 16e9, diskFreeBytes: 90e9 };
const NOW = new Date('2026-12-24T12:00:00Z');
const later = (ms: number) => new Date(NOW.getTime() + ms);

describe.skipIf(!TEST_DATABASE_URL)('the runners of a workspace', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let shop: string;
  let contoso: string;

  const add = (name = 'taller') => addRunner(db, shop, { name, slots: 2 }, 'ana', NOW);
  const joined = async () => {
    const { id, code } = await add();
    return { id, ...(await joinRunner(db, code, MACHINE, NOW)) };
  };

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });
  afterAll(async () => drop());

  beforeEach(async () => {
    await db.deleteFrom('runners').execute();
    await db.deleteFrom('workspaces').execute();
    const workspace = async (slug: string, name: string) =>
      String((await db.insertInto('workspaces').values({ slug, name, issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow()).id);
    shop = await workspace('tienda', 'Tienda');
    contoso = await workspace('contoso', 'Contoso');
  });

  it('keeps neither the code nor the credential as they are', async () => {
    const { code } = await add();
    const { secret } = await joinRunner(db, code, MACHINE, NOW);
    await add('otro');

    const rows = JSON.stringify(await db.selectFrom('runners').selectAll().execute());

    expect(code).toMatch(/^RNR-[A-Z2-9]{5}-[A-Z2-9]{5}$/);
    expect(rows).not.toContain(code);
    expect(rows).not.toContain(secret);
  });

  it('takes a code once, even from two machines at the same time', async () => {
    const { code } = await add();

    const results = await Promise.allSettled([joinRunner(db, code, MACHINE, NOW), joinRunner(db, code, MACHINE, NOW)]);

    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
  });

  // #1381: from the page, for the machine's next beat, once.
  it('tells a machine once to try its install again', async () => {
    const { id, secret } = await joined();
    await askInstall(db, shop, id);

    const first = await beatRunner(db, secret, MACHINE, NOW);
    const second = await beatRunner(db, secret, MACHINE, NOW);

    expect([first?.install, second?.install]).toEqual([true, undefined]);
    await expect(askInstall(db, contoso, id)).rejects.toThrow('Ese runner ya no existe.');
  });

  it('refuses a code that ran out, and the one before when another is made', async () => {
    const { id, code } = await add();

    const late = await joinRunner(db, code, MACHINE, later(16 * 60_000)).catch((e: Error) => e);
    const renewed = await renewCode(db, shop, id, NOW);
    const old = await joinRunner(db, code, MACHINE, NOW).catch((e: Error) => e);
    const fine = await joinRunner(db, renewed, MACHINE, NOW);

    expect((late as Error).message).toContain('ya se usó o venció');
    expect((old as Error).message).toContain('ya se usó o venció');
    expect(fine).toMatchObject({ name: 'taller', workspace: 'Tienda' });
  });

  it('is waiting, connected and lost as its machine answers', async () => {
    const { id, code } = await add();
    const states = async (at: Date) => (await listRunners(db, shop, at)).map((r) => r.state);

    const before = await states(NOW);
    await joinRunner(db, code, MACHINE, NOW);
    const now = await states(later(1_000));
    const silent = await states(later(LOST_MS));

    expect([before, now, silent]).toEqual([['waiting'], ['connected'], ['lost']]);
    expect((await listRunners(db, shop, NOW))[0]).toMatchObject({ id, codeUntil: null, machine: MACHINE });
  });

  it("keeps the machine's pause when the dashboard lifts its own", async () => {
    const { id, secret } = await joined();
    await pauseRunner(db, shop, id, true, NOW);

    const both = await pauseFromMachine(db, secret, true, NOW);
    await pauseRunner(db, shop, id, false, NOW);
    const after = await beatRunner(db, secret, MACHINE, NOW);

    expect(both?.paused).toEqual(['dashboard', 'machine']);
    expect(after).toEqual({ name: 'taller', workspace: 'Tienda', slots: 2, paused: ['machine'] });
  });

  it('answers nothing to a machine that was removed, or with another credential', async () => {
    const { id, secret } = await joined();
    await removeRunner(db, shop, id);

    const answers = [await beatRunner(db, secret, MACHINE, NOW), await beatRunner(db, '', MACHINE, NOW), await pauseFromMachine(db, 'otra', true, NOW)];

    expect(answers).toEqual([null, null, null]);
  });

  it("doesn't show or change the runners of another workspace", async () => {
    const { id } = await add();

    const seen = await listRunners(db, contoso, NOW);
    const errors = await Promise.allSettled([removeRunner(db, contoso, id), pauseRunner(db, contoso, id, true), renewCode(db, contoso, id)]);

    expect(seen).toEqual([]);
    expect(errors.map((e) => e.status)).toEqual(['rejected', 'rejected', 'rejected']);
    expect(await listRunners(db, shop, NOW)).toMatchObject([{ id, paused: [] }]);
  });

  it('asks for a name of its own and slots from 1 to 8', async () => {
    await add();

    const errors = await Promise.all(
      [
        { name: ' ', slots: 2 },
        { name: 'taller', slots: 2 },
        { name: 'otro', slots: 0 },
        { name: 'otro', slots: '2' },
      ].map((input) => addRunner(db, shop, input, 'ana').catch((e: Error) => e.message)),
    );

    expect(errors).toEqual([
      'Falta el nombre del runner.',
      'Ya hay un runner taller en este workspace.',
      'Los turnos van de 1 a 8.',
      'Los turnos van de 1 a 8.',
    ]);
  });
});
