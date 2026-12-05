import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { RepoEntry } from '@platform/agents/repo-context.js';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import {
  PROBE_IDLE_MS,
  PROBE_WAITING_MS,
  resetModelImportCheck,
  resetProbes,
  scheduleModelImport,
  scheduleOutbox,
  schedulePortalProgress,
  scheduleProbes,
  refreshSettings,
  scheduleTick,
  improveDue,
  type ProbeDeps,
} from './scheduler.js';
import { NO_PROBE } from '@platform/integrations/github/probe.js';
import type { LiveEvent } from '@platform/events/bus.js';
import { config } from '@platform/config/config.js';

// The model import's job (#501): queued once an hour, for every repo (plan B, B2a: the planner decides from the model).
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

  it('queues a pass for each repo, flag or not, once per hour', async () => {
    const first = await scheduleModelImport(db, new Date('2026-10-20T10:16:00'), repos);
    resetModelImportCheck();
    const again = await scheduleModelImport(db, new Date('2026-10-20T10:40:00'), repos);

    const jobs = await db.selectFrom('jobs').select(['kind', 'repo']).orderBy('repo').execute();
    expect(first).toEqual(['acme/tienda', 'acme/web']);
    expect(again).toEqual([]);
    expect(jobs).toEqual([
      { kind: 'model-import', repo: 'acme/tienda' },
      { kind: 'model-import', repo: 'acme/web' },
    ]);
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

// Without webhooks (#503): a probe of each repo, and a tick of the one that changed.
describe.skipIf(!TEST_DATABASE_URL)('scheduleProbes', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));

  beforeEach(async () => {
    await db.deleteFrom('jobs').execute();
    resetProbes();
  });

  afterAll(async () => drop());

  const T0 = Date.parse('2026-11-14T12:00:00Z');
  const ENTRIES: RepoEntry[] = [
    { productRepo: 'contoso/contoso', productRepoPath: '/r/contoso' },
    { productRepo: 'northwind/shoppingcart', productRepoPath: '/r/shoppingcart' },
  ];

  // contoso has a work waiting; the probe says `changed` for the repos in it.
  const deps = (changed: string[], probed: string[] = [], told: LiveEvent[] = []): ProbeDeps => ({
    repos: async () => ENTRIES,
    waiting: async (repo) => repo === 'contoso/contoso',
    probe: async (repo, _last, opts) => {
      probed.push(`${repo}${opts.prs ? ' +prs' : ''}`);
      const moved = changed.includes(repo);
      return { changed: moved, numbers: moved ? [7] : [], next: { ...NO_PROBE, etag: 'W/"1"' } };
    },
    tell: (event) => void told.push(event),
  });

  it('queues a tick of the repo that changed, and only of it', async () => {
    const ticked = await scheduleProbes(db, T0, deps(['contoso/contoso']));

    const jobs = await db.selectFrom('jobs').select(['kind', 'repo']).execute();
    expect(ticked).toEqual(['contoso/contoso']);
    expect(jobs).toEqual([{ kind: 'tick', repo: 'contoso/contoso' }]);
  });

  it('tells the dashboard what changed, even when a tick of the repo is already queued (#641)', async () => {
    const told: LiveEvent[] = [];
    await scheduleProbes(db, T0, deps(['contoso/contoso'], [], told));

    resetProbes();
    await scheduleProbes(db, T0, deps(['contoso/contoso'], [], told));

    expect(told).toEqual([
      { type: 'github', repo: 'contoso/contoso', numbers: [7] },
      { type: 'github', repo: 'contoso/contoso', numbers: [7] },
    ]);
    expect(await db.selectFrom('jobs').select('kind').execute()).toHaveLength(1);
  });

  it('looks every minute where a work waits, every ten where none does, and at the PRs only there', async () => {
    const probed: string[] = [];
    await scheduleProbes(db, T0, deps([], probed));

    await scheduleProbes(db, T0 + PROBE_WAITING_MS, deps([], probed));
    await scheduleProbes(db, T0 + PROBE_IDLE_MS, deps([], probed));

    expect(probed).toEqual(['contoso/contoso +prs', 'northwind/shoppingcart', 'contoso/contoso +prs', 'contoso/contoso +prs', 'northwind/shoppingcart']);
  });

  it("doesn't count a repo's tick as the reconciliation of every repo", async () => {
    await scheduleProbes(db, T0, deps(['contoso/contoso']));

    const whole = await scheduleTick(db, new Date(T0 + 60_000));

    expect(whole).toBe(true);
  });

  // #617: with webhooks the probe is a safety net, for a delivery GitHub lost.
  it('with webhooks, asks for nothing on the first probe nor for a change a delivery already brought', async () => {
    const delivered = new Map<string, Date>();
    const withHooks = { ...deps(['contoso/contoso', 'northwind/shoppingcart']), delivered: async (repo: string) => delivered.get(repo) ?? null };
    const first = await scheduleProbes(db, T0, withHooks);
    delivered.set('contoso/contoso', new Date(T0 + 30_000));

    const later = await scheduleProbes(db, T0 + 11 * 60_000, withHooks);

    expect(first).toEqual([]);
    expect(later).toEqual(['northwind/shoppingcart']);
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
});
