import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { createSession, type NewSession } from '../store.js';
import {
  createPrototype,
  listPrototypes,
  PrototypeBusy,
  PrototypeUnknown,
  savePrototypeVersion,
  STALE_MS,
  takeUntold,
  updatePrototype,
} from '../prototypes.js';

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

  it('makes one at a time, and a change to one is its next version (#931)', async () => {
    // Arrange
    const session = await createSession(db, newSession());
    const first = await createPrototype(db, session, { instruction: 'La pestaña', requestedBy: 'ana-dev' });

    // Act
    const busy = createPrototype(db, session, { instruction: 'Otra', requestedBy: 'luis-qa' });
    await expect(busy).rejects.toEqual(new PrototypeBusy(1));
    const v1 = await savePrototypeVersion(db, session, first.n, { html: '<p>uno</p>', message: 'La pestaña.' });
    const unknown = createPrototype(db, session, { instruction: 'En verde', requestedBy: 'ana-dev', of: 5 });
    await expect(unknown).rejects.toEqual(new PrototypeUnknown(5));
    const again = await createPrototype(db, session, { instruction: 'En verde', requestedBy: 'luis-qa', of: 1 });
    const v2 = await savePrototypeVersion(db, session, first.n, { html: '<p>dos</p>', message: 'En verde.' });
    const second = await createPrototype(db, session, { instruction: 'Otra pantalla', requestedBy: 'ana-dev' });

    // Assert
    expect([v1, v2]).toEqual([1, 2]);
    expect(again).toMatchObject({ n: 1, status: 'queued', instruction: 'En verde', requestedBy: 'luis-qa', version: 1 });
    expect((await listPrototypes(db, session.id)).map((p) => [p.n, p.status, p.version, p.html])).toEqual([
      [1, 'done', 2, '<p>dos</p>'],
      [2, 'queued', 0, null],
    ]);
    expect(second.n).toBe(2);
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
