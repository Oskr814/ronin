import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { resetModelImportCheck, scheduleModelImport, scheduleOutbox } from './scheduler.js';

// The model import's job (#501): queued once an hour, only for the repos with the flag.
describe.skipIf(!TEST_DATABASE_URL)('scheduleModelImport', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));

  beforeEach(async () => {
    await db.deleteFrom('jobs').execute();
    resetModelImportCheck();
  });

  afterAll(async () => drop());

  const repos = async (): Promise<RepoEntry[]> => [
    { productRepo: 'acme/tienda', productRepoPath: '/r/tienda', model: { import: true } },
    { productRepo: 'acme/web', productRepoPath: '/r/web' },
  ];

  it('queues a pass for each repo with the flag, once per hour', async () => {
    const first = await scheduleModelImport(db, new Date('2026-10-20T10:16:00'), repos);
    resetModelImportCheck();
    const again = await scheduleModelImport(db, new Date('2026-10-20T10:40:00'), repos);

    const jobs = await db.selectFrom('jobs').select(['kind', 'repo']).execute();
    expect(first).toEqual(['acme/tienda']);
    expect(again).toEqual([]);
    expect(jobs).toEqual([{ kind: 'model-import', repo: 'acme/tienda' }]);
  });

  it('queues nothing when no repo has it on', async () => {
    const queued = await scheduleModelImport(db, new Date('2026-10-20T10:16:00'), async () => [{ productRepo: 'acme/web', productRepoPath: '/r/web' }]);

    expect(queued).toEqual([]);
    expect(await db.selectFrom('jobs').selectAll().execute()).toEqual([]);
  });
});

// The outbox's dispatch (#501, §7): queued when a write is due, once.
describe.skipIf(!TEST_DATABASE_URL)('scheduleOutbox', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));

  beforeEach(async () => {
    await db.deleteFrom('jobs').execute();
    await db.deleteFrom('outbox').execute();
    await db.deleteFrom('connections').execute();
  });

  afterAll(async () => drop());

  const noteWrite = async (at: string) => {
    const conn = await db
      .insertInto('connections')
      .values({ integration: 'github', name: 'GitHub', roles: ['issues'], actor_profile: 'app', config: '{}' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('outbox')
      .values({ connection_id: conn.id, operation: 'issues.comment', payload: '{}', idempotency_key: 'k', acting_as: 'app', next_attempt_at: at })
      .execute();
  };

  it('queues nothing while no write is due', async () => {
    await noteWrite('2026-11-13T12:05:00Z');

    const queued = await scheduleOutbox(db, new Date('2026-11-13T12:00:00Z'));

    expect(queued).toBe(false);
    expect(await db.selectFrom('jobs').selectAll().execute()).toEqual([]);
  });

  it('queues one pass when a write is due, and not a second while it waits', async () => {
    await noteWrite('2026-11-13T12:00:00Z');

    const first = await scheduleOutbox(db, new Date('2026-11-13T12:00:00Z'));
    const again = await scheduleOutbox(db, new Date('2026-11-13T12:00:20Z'));

    expect(first).toBe(true);
    expect(again).toBe(false);
    expect(await db.selectFrom('jobs').select('kind').execute()).toEqual([{ kind: 'outbox' }]);
  });
});
