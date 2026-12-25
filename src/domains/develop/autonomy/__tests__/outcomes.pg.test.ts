import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { config } from '@platform/config/config.js';
import { listOutcomes, recordOutcome } from '../outcomes.js';
import type { Outcome } from '../types.js';

describe.skipIf(!TEST_DATABASE_URL)('work_outcomes (#739)', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  const outcome: Outcome = {
    repo: 'northwind/shoppingcart',
    pr: 12,
    app: 'backoffice',
    source: 'issue',
    estimated: null,
    actual: 'A2',
    reasons: ['crea una pantalla, una ruta o un endpoint'],
    deviation: null,
    files: 4,
    mergedAt: '2026-11-20T10:00:00.000Z',
  };

  it('keeps one per PR: a portal request’s, noted later with its proposal, replaces the merge’s', async () => {
    await recordOutcome(db, outcome);
    await recordOutcome(db, { ...outcome, source: 'portal', requestNumber: 7, estimated: 'A1', deviation: { files: ['apps/api/x.cs'], zones: [] } });

    const all = await listOutcomes(db, { repos: ['northwind/shoppingcart'] });

    expect(all).toEqual([{ ...outcome, source: 'portal', requestNumber: 7, estimated: 'A1', deviation: { files: ['apps/api/x.cs'], zones: [] } }]);
  });

  it('lists only the repos and the period asked for', async () => {
    await recordOutcome(db, { ...outcome, repo: 'contoso/contoso', pr: 3 });
    await recordOutcome(db, { ...outcome, pr: 13, mergedAt: '2026-10-01T00:00:00.000Z' });

    const recent = await listOutcomes(db, { repos: ['northwind/shoppingcart'], since: new Date('2026-11-01T00:00:00Z') });

    expect(recent.map((o) => o.pr)).toEqual([12]);
    expect(await listOutcomes(db, { repos: [] })).toEqual([]);
  });

  it('leaves what people asked to be read, once per PR, only with Métricas on (#1341)', async () => {
    const stateOf = async (pr: number) => (await db.selectFrom('work_outcomes').select('asks_state').where('pr', '=', pr).executeTakeFirstOrThrow()).asks_state;
    await recordOutcome(db, { ...outcome, pr: 19 });
    Object.assign(config, { metricsEnabled: true });
    await recordOutcome(db, { ...outcome, pr: 20 });
    const first = await stateOf(20);
    await db.updateTable('work_outcomes').set({ asks_state: 'read' }).where('pr', '=', 20).execute();

    await recordOutcome(db, { ...outcome, pr: 20, source: 'portal', requestNumber: 9 });

    Object.assign(config, { metricsEnabled: false });
    expect(await stateOf(19)).toBeNull();
    expect(first).toBe('pending');
    expect(await stateOf(20)).toBe('read');
  });
});
