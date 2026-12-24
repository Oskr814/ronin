import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CentralRuns } from '../db/schema.js';
import type { Db } from '../db/db.js';
import { TEST_DATABASE_URL, testDb } from '../db/testing.js';
import { placeRun, type Placed, type PlaceOptions } from './placement.js';
import type { RemoteLaunch } from './protocol.js';

const launch = { runId: 'r', label: 'fix-issue #1', repo: 'northwind/shoppingcart' } as RemoteLaunch;

describe.skipIf(!TEST_DATABASE_URL)('where a run goes', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let workspace: string;

  const add = async (name: string, { slots = 2, cpu = 0, mem = 0, seen = Date.now() } = {}) => {
    const row = await db
      .insertInto('runners')
      .values({
        workspace_id: workspace,
        name,
        slots,
        created_by: 'ana',
        joined_at: new Date().toISOString(),
        last_seen_at: new Date(seen).toISOString(),
        machine: JSON.stringify({ cores: 4, cpu, memUsedBytes: mem * 100, memTotalBytes: 100, diskFreeBytes: 1 }),
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    return row.id;
  };
  const use = (central_runs: CentralRuns) => db.updateTable('workspaces').set({ central_runs }).execute();
  const where = (placed: Placed) => (typeof placed === 'string' ? placed : placed.runner.name);
  let runs = 0;
  const place = async (opts?: PlaceOptions) => where(await placeRun(db, { ...launch, runId: `r${++runs}` }, opts));

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of ['runners', 'projects', 'workspaces'] as const) await db.deleteFrom(table).execute();
    const row = await db.insertInto('workspaces').values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow();
    workspace = row.id;
    await db
      .insertInto('projects')
      .values({ workspace_id: workspace, repo: 'northwind/shoppingcart' } as never)
      .execute();
  });

  it('goes to the least loaded, by its runs, its CPU and its memory', async () => {
    await add('ocupado', { cpu: 0.7 });
    await add('lleno', { mem: 0.6 });
    await add('libre', { cpu: 0.1 });

    const placed = [await place(), await place(), await place(), await place(), await place()];

    expect(placed).toEqual(['libre', 'libre', 'lleno', 'lleno', 'ocupado']);
  });

  it('gives no second run to a machine at its limit, but does give it a first one', async () => {
    await add('justo', { slots: 4, cpu: 0.95 });

    const placed = [await place(), await place()];

    expect(placed).toEqual(['justo', 'central']);
  });

  it('uses the central node as any other when the workspace says so', async () => {
    await add('taller', { cpu: 0.5 });
    await use('any');

    const idle = await place({ centralLoad: () => 0.2 });
    const busy = await place({ centralLoad: () => 0.8 });

    expect([idle, busy]).toEqual(['central', 'taller']);
  });

  it('waits instead of using the central node when the workspace says never', async () => {
    await use('never');
    const none = await place();
    const id = await add('apagado', { seen: 0 });

    const off = await place();
    const away = await place({ away: new Set([id]) });
    const unable = await place({ except: new Set([id]) });

    expect([none, off, away, unable]).toEqual(['central', 'wait', 'wait', 'nobody']);
  });

  it('goes on in the central node when its runner left it halfway', async () => {
    const id = await add('taller');

    const placed = await place({ away: new Set([id]) });

    expect(placed).toBe('central');
  });
});
