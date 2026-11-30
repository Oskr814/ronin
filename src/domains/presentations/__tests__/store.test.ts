import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { addPresentationRun, finishPresentation, latestPresentation, requestPresentation, startPresentation } from '../store.js';
import type { Presentation } from '../parts.js';

const DATA: Presentation = { summary: ['Pagina los pedidos.'], files: [], lines: 0, covered: 0, dropped: [] };
const HEAD = { repo: 'acme/web', pr: 12, headSha: 'aaa111' };

describe.skipIf(!TEST_DATABASE_URL)('a PR’s presentations', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());
  beforeEach(async () => {
    await db.deleteFrom('pr_presentations').execute();
  });

  it('makes one per head, and gives the one being made to whoever asks again', async () => {
    const first = await requestPresentation(db, { ...HEAD, by: 'ana-dev' });

    const second = await requestPresentation(db, { ...HEAD, by: 'beto-dev' });

    expect(first).toMatchObject({ existing: false, row: { status: 'pending', requestedBy: 'ana-dev', runIds: [] } });
    expect(second).toMatchObject({ existing: true, row: { requestedBy: 'ana-dev' } });
  });

  it('keeps what its worker made, and makes it again only when asked to', async () => {
    await requestPresentation(db, { ...HEAD, by: 'ana-dev' });
    await startPresentation(db, HEAD, 'run');
    await addPresentationRun(db, HEAD, '20261025T120000-abc');
    await finishPresentation(db, HEAD, { data: DATA });

    const kept = await requestPresentation(db, { ...HEAD, by: 'beto-dev' });
    const again = await requestPresentation(db, { ...HEAD, by: 'beto-dev', again: true });

    expect(kept).toMatchObject({ existing: true, row: { status: 'ready', source: 'run', data: DATA, runIds: ['20261025T120000-abc'] } });
    expect(again).toMatchObject({ existing: false, row: { status: 'pending', source: null, data: null, runIds: [], requestedBy: 'beto-dev' } });
  });

  it('shows the head’s, or else the last one of the PR', async () => {
    await requestPresentation(db, { ...HEAD, by: 'ana-dev' });
    await finishPresentation(db, HEAD, { error: 'el agente no dejó su resultado' });

    const older = await latestPresentation(db, 'acme/web', 12, 'bbb222');
    const none = await latestPresentation(db, 'acme/web', 13, 'bbb222');

    expect(older).toMatchObject({ headSha: 'aaa111', status: 'failed', error: 'el agente no dejó su resultado' });
    expect(none).toBeNull();
  });

  it('counts one whose worker died as failed, and makes it again', async () => {
    await requestPresentation(db, { ...HEAD, by: 'ana-dev' });
    await db
      .updateTable('pr_presentations')
      .set({ requested_at: sql<string>`now() - interval '3 hours'` })
      .execute();

    const again = await requestPresentation(db, { ...HEAD, by: 'beto-dev' });

    expect(again).toMatchObject({ existing: false, row: { status: 'pending', requestedBy: 'beto-dev' } });
  });
});
