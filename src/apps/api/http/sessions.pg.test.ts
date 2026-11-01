import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setDb, type Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { newSessionId, sessionStore } from './sessions.js';

const DAY = 86_400_000;

// sessions.test.ts's store, with the sessions in Postgres.
describe.skipIf(!TEST_DATABASE_URL)('sessionStore, in dashboard_sessions', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  beforeEach(async () => {
    setDb(db);
    await db.deleteFrom('dashboard_sessions').execute();
  });
  afterAll(async () => {
    setDb(null);
    await drop();
  });

  it('keeps a session by its id hash, and never the id itself', async () => {
    const sid = newSessionId();

    await sessionStore.add(sid, { login: 'persona', expiresAt: Date.now() + DAY });

    expect(await sessionStore.find(sid)).toMatchObject({ login: 'persona' });
    expect(await sessionStore.find(newSessionId())).toBeNull();
    expect(JSON.stringify(await db.selectFrom('dashboard_sessions').selectAll().execute())).not.toContain(sid);
  });

  it('forgets one at logout, all of a person at once, and the expired ones on the way', async () => {
    const [a, b, c, old] = [newSessionId(), newSessionId(), newSessionId(), newSessionId()];
    await sessionStore.add(old, { login: 'luis', expiresAt: Date.now() - 1_000 });
    await sessionStore.add(a, { login: 'ana', expiresAt: Date.now() + DAY });
    await sessionStore.add(b, { login: 'ana', expiresAt: Date.now() + DAY });
    await sessionStore.add(c, { login: 'luis', expiresAt: Date.now() + DAY });

    await sessionStore.remove(a);
    const ended = await sessionStore.removeLogin('ana');

    expect(ended).toBe(1);
    expect(await sessionStore.find(b)).toBeNull();
    expect(await sessionStore.find(old)).toBeNull();
    expect(await sessionStore.find(c)).toMatchObject({ login: 'luis' });
  });
});
