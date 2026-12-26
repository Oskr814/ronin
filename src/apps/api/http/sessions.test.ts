import { describe, expect, it, vi } from 'vitest';
import { cachedSessions, memorySessionStore, newSessionId, sessionStore } from './sessions.js';
import { useTestDb } from '@platform/db/use-test-db.js';

// The sessions, in dashboard_sessions (only there since #831).
const db = useTestDb(['dashboard_sessions']);

const DAY = 86_400_000;

describe('sessionStore', () => {
  const stored = async () => JSON.stringify(await db().selectFrom('dashboard_sessions').selectAll().execute());

  it('keeps a session by its id, and never the id itself', async () => {
    const sid = newSessionId();

    await sessionStore.add(sid, { login: 'persona', expiresAt: Date.now() + DAY });

    expect(await sessionStore.find(sid)).toMatchObject({ login: 'persona' });
    expect(await sessionStore.find(newSessionId())).toBeNull();
    expect(await stored()).not.toContain(sid);
  });

  it('forgets one at logout, and all of a person at once', async () => {
    const [a, b, c] = [newSessionId(), newSessionId(), newSessionId()];
    await sessionStore.add(a, { login: 'ana', expiresAt: Date.now() + DAY });
    await sessionStore.add(b, { login: 'ana', expiresAt: Date.now() + DAY });
    await sessionStore.add(c, { login: 'luis', expiresAt: Date.now() + DAY });

    await sessionStore.remove(a);
    const ended = await sessionStore.removeLogin('ana');

    expect(ended).toBe(1);
    expect(await sessionStore.find(b)).toBeNull();
    expect(await sessionStore.find(c)).toMatchObject({ login: 'luis' });
  });

  it('drops the expired ones when it keeps a new one', async () => {
    const old = newSessionId();
    // Well past: what's expired is told by Postgres's clock, which may run some ms behind this one.
    await sessionStore.add(old, { login: 'ana', expiresAt: Date.now() - 60_000 });

    await sessionStore.add(newSessionId(), { login: 'ana', expiresAt: Date.now() + DAY });

    expect(await sessionStore.find(old)).toBeNull();
    expect(await db().selectFrom('dashboard_sessions').select('login').execute()).toHaveLength(1);
  });
});

describe('cachedSessions', () => {
  it('asks the store at most once per period', async () => {
    const store = memorySessionStore();
    await store.add('s', { login: 'ana', expiresAt: Date.now() + DAY });
    const find = vi.spyOn(store, 'find');
    let now = 0;
    const cached = cachedSessions(store, 5_000, () => now);

    await cached.find('s');
    await cached.find('s');
    now = 5_000;
    await cached.find('s');

    expect(find).toHaveBeenCalledTimes(2);
  });

  it('forgets at once what it removes itself', async () => {
    const store = memorySessionStore();
    const cached = cachedSessions(store, 5_000, () => 0);
    await cached.add('s', { login: 'ana', expiresAt: Date.now() + DAY });
    await cached.add('t', { login: 'ana', expiresAt: Date.now() + DAY });
    await cached.find('s');

    await cached.remove('s');
    await cached.removeLogin('ana');

    expect(await cached.find('s')).toBeNull();
    expect(await cached.find('t')).toBeNull();
  });

  it('sees within the period what another process removed', async () => {
    const store = memorySessionStore();
    let now = 0;
    const cached = cachedSessions(store, 5_000, () => now);
    await cached.add('s', { login: 'ana', expiresAt: Date.now() + DAY });

    await store.remove('s');
    const meanwhile = await cached.find('s');
    now = 5_000;
    const after = await cached.find('s');

    expect(meanwhile).not.toBeNull();
    expect(after).toBeNull();
  });
});
