import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { scheduleOutbox, schedulePortalProgress, refreshSettings, scheduleTick, improveDue, scheduleImprove } from './scheduler.js';
import { enqueue } from './store.js';
import { config } from '@platform/config/config.js';
import type { RepoEntry } from '@platform/agents/repo-context.js';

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

// The portal's requests by their works (#838): a pass when the model moved one.
describe.skipIf(!TEST_DATABASE_URL)('schedulePortalProgress', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  const moved = (kind: string) => db.insertInto('events').values({ source: 'tick', kind, payload: '{}' }).execute();
  const queued = async () => (await db.selectFrom('jobs').select('kind').where('kind', '=', 'portal-progress').execute()).length;

  it('queues a pass when it starts and whenever a work or a change moved, not for other events', async () => {
    await db.deleteFrom('jobs').execute();

    const first = await schedulePortalProgress(db);
    const same = await schedulePortalProgress(db);
    await moved('work.attempts');
    const other = await schedulePortalProgress(db);
    await moved('change.state');
    const changed = await schedulePortalProgress(db);

    expect([first, same, other, changed]).toEqual([true, false, false, true]);
    // The second joins the one still queued.
    expect(await queued()).toBe(1);
  });
});

// The periodic review (#739): once a week per repo.
describe('improveDue', () => {
  it('is due on Mondays from 12:00 UTC, once a week', () => {
    const monday = new Date('2026-11-23T12:30:00Z');

    expect(improveDue(monday, null)).toBe(true);
    expect(improveDue(new Date('2026-11-23T11:00:00Z'), null)).toBe(false);
    expect(improveDue(new Date('2026-11-24T12:30:00Z'), null)).toBe(false);
    expect(improveDue(monday, new Date('2026-11-23T12:00:00Z'))).toBe(false);
    expect(improveDue(monday, new Date('2026-11-16T12:00:00Z'))).toBe(true);
  });
});

// The interval saved in Ajustes while the runner runs: the API saves it, the
// runner's scheduler reads it on its next pass, not on its next restart.
describe.skipIf(!TEST_DATABASE_URL)('scheduleTick', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));

  afterAll(async () => {
    await db.deleteFrom('settings').execute();
    await refreshSettings(db);
    await drop();
  });

  it('follows an interval saved after the runner started', async () => {
    const T0 = new Date('2026-11-22T23:30:05Z');
    await scheduleTick(db, T0);
    await db.deleteFrom('settings').execute();
    await db
      .insertInto('settings')
      .values({ key: 'tick.intervalMinutes', value: JSON.stringify(5), updated_by: 'ana' })
      .execute();
    await sql`update jobs set status = 'done', created_at = ${T0} where kind = 'tick'`.execute(db);

    const due = await scheduleTick(db, new Date('2026-11-22T23:35:20Z'));

    expect(due).toBe(true);
    expect(config.tickIntervalMinutes).toBe(5);
  });

  it("doesn't count one repository's tick as the reconciliation of every one", async () => {
    // Arrange
    await db.deleteFrom('jobs').execute();
    await enqueue(db, 'tick', { repo: 'contoso/contoso', dedupeKey: 'tick:contoso/contoso' });

    // Act
    const whole = await scheduleTick(db, new Date('2026-11-24T12:00:00Z'));

    // Assert
    expect(whole).toBe(true);
  });
});

// The periodic review is read and decided in Métricas: off, nobody would see it.
describe.skipIf(!TEST_DATABASE_URL)('scheduleImprove', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));

  afterAll(async () => {
    Object.assign(config, { metricsEnabled: false });
    await drop();
  });

  it('queues the week of each repo only with Métricas on', async () => {
    // Arrange
    const monday = new Date('2026-12-21T13:00:00Z');
    const repos = async () => [{ productRepo: 'northwind/shoppingcart' }] as RepoEntry[];

    // Act
    const off = await scheduleImprove(db, monday, repos);
    Object.assign(config, { metricsEnabled: true });
    const on = await scheduleImprove(db, monday, repos);

    // Assert
    expect(off).toEqual([]);
    expect(on).toEqual(['northwind/shoppingcart']);
  });
});
