import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { createSession, type NewSession } from '../store.js';
import { createPrototype, listPrototypes, PrototypeBusy, STALE_MS, takeUntold, updatePrototype } from '../prototypes.js';

let next = 1;
const newSession = (): NewSession => {
  const n = next++;
  return {
    repo: 'northwind/shoppingcart',
    issue: String(n),
    issueNumber: n,
    issueKey: `northwind/shoppingcart#${n}`,
    workId: null,
    item: `northwind/shoppingcart#${n}`,
    appName: 'webapp',
    requestedBy: 'ana-dev',
    branch: `ronin/${n}/spec`,
    specDir: 'docs/ronin/specs/2026-11-29-x',
  };
};

// A spec's prototypes (#801), against a real Postgres.
describe.skipIf(!TEST_DATABASE_URL)("a spec's prototypes", () => {
  let db: Db;
  let drop: () => Promise<void>;

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  it('makes one at a time, each adjusting the last that came out', async () => {
    const session = await createSession(db, newSession());
    const first = await createPrototype(db, session, { instruction: 'La pestaña', requestedBy: 'ana-dev' });

    const busy = createPrototype(db, session, { instruction: 'Otra', requestedBy: 'luis-qa' });
    await expect(busy).rejects.toEqual(new PrototypeBusy(1));
    await updatePrototype(db, session, first.n, { status: 'failed', error: 'no salió' });
    const second = await createPrototype(db, session, { instruction: 'Otra vez', requestedBy: 'ana-dev' });
    await updatePrototype(db, session, second.n, { status: 'done', patch: 'diff' });
    const third = await createPrototype(db, session, { instruction: 'Con el total', requestedBy: 'ana-dev' });

    expect([first.fromN, second.fromN, third.fromN]).toEqual([null, null, 2]);
    expect((await listPrototypes(db, session.id)).map((p) => [p.n, p.status])).toEqual([
      [1, 'failed'],
      [2, 'done'],
      [3, 'queued'],
    ]);
  });

  it('lets a new one through when the one going lost its worker long ago', async () => {
    const session = await createSession(db, newSession());
    const stuck = await createPrototype(db, session, { instruction: 'La pestaña', requestedBy: 'ana-dev' });
    await db
      .updateTable('spec_prototypes')
      .set({ status: 'running', created_at: new Date(Date.now() - STALE_MS - 60_000).toISOString() })
      .where('session_id', '=', session.id)
      .execute();

    const next = await createPrototype(db, session, { instruction: 'Otra', requestedBy: 'ana-dev' });

    expect(next.n).toBe(2);
    expect((await listPrototypes(db, session.id)).find((p) => p.n === stuck.n)).toMatchObject({ status: 'failed', error: 'se cortó porque ronin se reinició' });
  });

  it('tells the agent once of each one that ended', async () => {
    const session = await createSession(db, newSession());
    const p = await createPrototype(db, session, { instruction: 'La pestaña', requestedBy: 'ana-dev' });

    const going = await takeUntold(db, session.id);
    await updatePrototype(db, session, p.n, { status: 'done', message: 'Listo' });
    const ended = await takeUntold(db, session.id);
    const again = await takeUntold(db, session.id);

    expect(going).toEqual([]);
    expect(ended.map((x) => x.n)).toEqual([1]);
    expect(again).toEqual([]);
  });
});
