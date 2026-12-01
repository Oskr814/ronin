import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { rmSync } from 'node:fs';
import { config } from '@platform/config/config.js';
import { setDb, type Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { claimWriting, getUpdate, listUpdates, MAX_ATTEMPTS, saveUpdate } from '../store.js';

const NOW = new Date('2026-10-25T12:00:00Z');

// The same behavior, whichever keeps them.
function behaves(name: string, setup: () => Promise<void>) {
  describe(name, () => {
    beforeEach(setup);

    it('takes the right to write an entry once, and again only after it failed, up to its tries', async () => {
      const first = await claimWriting('acme/app', 'v1.0.1', NOW);
      expect(first).toMatchObject({ repo: 'acme/app', tag: 'v1.0.1', state: 'writing', attempts: 1, createdAt: NOW.toISOString() });
      expect(await claimWriting('acme/app', 'v1.0.1', NOW)).toBeNull();
      await saveUpdate({ ...first!, state: 'failed', error: 'sin JSON' });
      const second = await claimWriting('acme/app', 'v1.0.1', NOW);
      expect(second).toMatchObject({ state: 'writing', attempts: MAX_ATTEMPTS });
      await saveUpdate({ ...second!, state: 'failed', error: 'otra vez' });
      expect(await claimWriting('acme/app', 'v1.0.1', NOW)).toBeNull();
    });

    it('keeps a written one, and lists them by repo', async () => {
      const entry = (await claimWriting('acme/app', 'v1.0.1', NOW))!;
      const written = {
        ...entry,
        state: 'ready' as const,
        summaries: { backoffice: 'Filtros nuevos.' },
        items: [{ title: 'Filtrar por cliente', text: 'En Pedidos.', app: 'backoffice', pr: 3 }],
        prIssues: { 3: [40] },
        writtenAt: NOW.toISOString(),
      };
      await saveUpdate(written);
      expect(await claimWriting('acme/app', 'v1.0.1', NOW)).toBeNull();
      await claimWriting('acme/otra', 'v2.0.0', NOW);
      expect(await getUpdate('acme/app', 'v1.0.1')).toEqual(written);
      expect((await listUpdates(['acme/app'])).map((u) => u.tag)).toEqual(['v1.0.1']);
      expect(await listUpdates([])).toEqual([]);
      expect((await listUpdates()).length).toBe(2);
    });
  });
}

behaves('updates store, in a file (without DATABASE_URL)', async () => {
  setDb(null);
  rmSync(`${config.portal.dataDir}/updates.json`, { force: true });
});

describe.skipIf(!TEST_DATABASE_URL)('with Postgres', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });
  afterAll(async () => {
    setDb(null);
    await drop();
  });
  behaves('updates store, in Postgres', async () => {
    setDb(db);
    await db.deleteFrom('portal_updates').execute();
  });
});
