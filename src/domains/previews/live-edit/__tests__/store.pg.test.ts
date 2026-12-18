import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import {
  addRequest,
  createSession,
  issueToken,
  listRequests,
  openRelay,
  openSessionOf,
  relayedBy,
  SessionTaken,
  TOKEN_TTL_MS,
  updateRequest,
  updateSession,
  useToken,
} from '../store.js';

describe.skipIf(!TEST_DATABASE_URL)('live sessions in the database', () => {
  let db: Db;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });

  afterAll(async () => {
    await drop();
  });

  it('allows one open session per preview, and a new one once it closes', async () => {
    const first = await createSession(db, { repo: 'northwind/shoppingcart', prNumber: 1, owner: 'ana-dev' });

    await expect(createSession(db, { repo: 'northwind/shoppingcart', prNumber: 1, owner: 'luis-qa' })).rejects.toEqual(new SessionTaken('ana-dev'));
    await updateSession(db, first.id, { status: 'closed', outcome: 'discarded' });
    const second = await createSession(db, { repo: 'northwind/shoppingcart', prNumber: 1, owner: 'luis-qa' });

    expect((await openSessionOf(db, 'northwind/shoppingcart', 1))?.id).toBe(second.id);
  });

  it('keeps what the session left: files, requests and how it ended', async () => {
    const s = await createSession(db, { repo: 'northwind/shoppingcart', prNumber: 2, owner: 'ana-dev' });

    await updateSession(db, s.id, {
      status: 'open',
      baseSha: 'a41c9e2',
      files: [{ path: 'app.css', status: 'modified', additions: 1, deletions: 1, patch: '@@', requests: [1] }],
      costUsd: 0.05,
    });
    await addRequest(db, s.id, { n: 1, text: 'Más aire', pick: { label: '<div>' } });
    await updateRequest(db, s.id, 1, { status: 'done', steps: ['Editó app.css'], reply: 'Listo.' });
    await updateSession(db, s.id, { status: 'closed', outcome: 'committed', commitSha: 'abc' });

    const [request] = await listRequests(db, s.id);
    expect(request).toMatchObject({ n: 1, text: 'Más aire', pick: { label: '<div>' }, status: 'done', steps: ['Editó app.css'], reply: 'Listo.' });
    expect(request!.endedAt).not.toBeNull();
    expect(await openSessionOf(db, 'northwind/shoppingcart', 2)).toBeNull();
  });

  it('spends a link once, for its session, before it expires', async () => {
    const s = await createSession(db, { repo: 'northwind/shoppingcart', prNumber: 3, owner: 'ana-dev' });
    const now = new Date();
    const token = await issueToken(db, s.id, 'ana-dev', 'owner', now);
    const late = await issueToken(db, s.id, 'luis-qa', 'viewer', now);

    expect(await useToken(db, 'otra', token, now)).toBeNull();
    expect(await useToken(db, s.id, token, now)).toEqual({ login: 'ana-dev', role: 'owner' });
    expect(await useToken(db, s.id, token, now)).toBeNull();
    expect(await useToken(db, s.id, late, new Date(now.getTime() + TOKEN_TTL_MS + 1))).toBeNull();
  });

  it('lets its process ask the API only with its key, open, and for who entered it (#1084)', async () => {
    // Arrange
    const s = await createSession(db, { repo: 'northwind/shoppingcart', prNumber: 4, owner: 'ronin' });
    await updateSession(db, s.id, { status: 'open' });
    const key = await openRelay(db, s.id);
    await useToken(db, s.id, await issueToken(db, s.id, 'ana-dev', 'owner'));
    await issueToken(db, s.id, 'luis-qa', 'viewer');

    // Act
    const asked = [
      await relayedBy(db, s.id, key, 'ana-dev'),
      await relayedBy(db, s.id, 'otra', 'ana-dev'),
      await relayedBy(db, s.id, key, 'luis-qa'),
      await relayedBy(db, s.id, key, 'eva'),
      await relayedBy(db, s.id, '', ''),
    ];
    await updateSession(db, s.id, { status: 'closed', outcome: 'empty' });
    const closed = await relayedBy(db, s.id, key, 'ana-dev');

    // Assert
    expect(asked.map((r) => r?.id ?? null)).toEqual([s.id, null, null, null, null]);
    expect(closed).toBeNull();
    const row = await db.selectFrom('live_sessions').select('control_token').where('id', '=', s.id).executeTakeFirstOrThrow();
    expect(row.control_token).not.toBe(key);
  });
});
