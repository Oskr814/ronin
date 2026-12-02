import { createHash, randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import { onStore } from '@platform/store/backend.js';

// The dashboard's sessions, on the server. The cookie (auth.ts) carries a
// random id next to the login and the token; here only that id's hash is
// kept, with whose it is and until when. A cookie whose session isn't here
// is no session, although it still decrypts: logging out, logging in again
// and GitHub refusing the token end it right away, not when the cookie
// expires.
//
// In dashboard_sessions.

export interface StoredSession {
  login: string;
  // Epoch ms.
  expiresAt: number;
}

export interface SessionStore {
  add(sid: string, session: StoredSession): Promise<void>;
  // Null: unknown, or already gone.
  find(sid: string): Promise<StoredSession | null>;
  remove(sid: string): Promise<void>;
  // Every session of the login: how many went.
  removeLogin(login: string): Promise<number>;
}

export const newSessionId = () => randomBytes(32).toString('base64url');
const hashOf = (sid: string) => createHash('sha256').update(sid).digest('hex');

export const sessionStore: SessionStore = {
  async add(sid, { login, expiresAt }) {
    const expires = new Date(expiresAt).toISOString();
    await onStore(
      // The expired ones go on the way: nobody else deletes them.
      async (db) => {
        await db
          .deleteFrom('dashboard_sessions')
          .where('expires_at', '<', sql<Date>`now()`)
          .execute();
        await db
          .insertInto('dashboard_sessions')
          .values({ session_hash: hashOf(sid), login, expires_at: expires })
          .execute();
      },
    );
  },
  async find(sid) {
    const row = await onStore(async (db) => {
      const r = await db.selectFrom('dashboard_sessions').select(['login', 'expires_at']).where('session_hash', '=', hashOf(sid)).executeTakeFirst();
      return r ? { login: r.login, expiresAt: new Date(r.expires_at).getTime() } : null;
    });
    return row;
  },
  async remove(sid) {
    await onStore(async (db) => {
      await db.deleteFrom('dashboard_sessions').where('session_hash', '=', hashOf(sid)).execute();
    });
  },
  async removeLogin(login) {
    return onStore(async (db) => Number((await db.deleteFrom('dashboard_sessions').where('login', '=', login).executeTakeFirst()).numDeletedRows));
  },
};

// The store, asked at most once every `ttlMs` per session: every request of
// the dashboard checks its session, and the page makes several at once. What
// this process removes is gone at once; what another one removed (none
// serves the dashboard today) within `ttlMs`.
export function cachedSessions(store: SessionStore, ttlMs = 5_000, clock = () => Date.now()): SessionStore {
  const cache = new Map<string, { value: StoredSession | null; at: number }>();
  const prune = () => {
    if (cache.size < 1_000) return;
    for (const [key, entry] of cache) if (clock() - entry.at >= ttlMs) cache.delete(key);
  };
  return {
    async add(sid, session) {
      await store.add(sid, session);
      prune();
      cache.set(hashOf(sid), { value: session, at: clock() });
    },
    async find(sid) {
      const key = hashOf(sid);
      const hit = cache.get(key);
      if (hit && clock() - hit.at < ttlMs) return hit.value;
      const value = await store.find(sid);
      // Removed while it was being read: it stays removed.
      const meanwhile = cache.get(key);
      if (meanwhile !== hit) return meanwhile?.value ?? null;
      prune();
      cache.set(key, { value, at: clock() });
      return value;
    },
    async remove(sid) {
      cache.set(hashOf(sid), { value: null, at: clock() });
      await store.remove(sid);
    },
    async removeLogin(login) {
      for (const [key, entry] of cache) if (entry.value?.login === login) cache.delete(key);
      return store.removeLogin(login);
    },
  };
}

// In memory, for the tests.
export function memorySessionStore(): SessionStore & { size(): number } {
  const sessions = new Map<string, StoredSession>();
  return {
    async add(sid, session) {
      sessions.set(hashOf(sid), session);
    },
    async find(sid) {
      return sessions.get(hashOf(sid)) ?? null;
    },
    async remove(sid) {
      sessions.delete(hashOf(sid));
    },
    async removeLogin(login) {
      const theirs = [...sessions].filter(([, s]) => s.login === login);
      for (const [hash] of theirs) sessions.delete(hash);
      return theirs.length;
    },
    size: () => sessions.size,
  };
}
