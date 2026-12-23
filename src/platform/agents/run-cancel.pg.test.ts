import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setDb, type Db } from '../db/db.js';
import { TEST_DATABASE_URL, testDb } from '../db/testing.js';
import { askCancel, cancelAskedBy, runEnded, runStarted, workRunsGoing } from './runs-store.js';

// Cancelling a work's runs (#1192), on their rows. Invented data.
describe.skipIf(!TEST_DATABASE_URL)("a work's runs going, and cancelling them", () => {
  let db: Db;
  let drop: () => Promise<void>;
  const REPO = 'northwind/shoppingcart';
  const start = (runId: string, over: Record<string, unknown> = {}) =>
    runStarted(
      db,
      runId,
      { repo: REPO, taskType: 'implement-slice', label: 'ENG-12', account: 'a', worktree: '/w', workId: '7', ...over },
      '2026-12-23T10:00:00.000Z',
    );

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => {
    setDb(null);
    await drop();
  });
  beforeEach(() => db.deleteFrom('runs').execute());

  it("finds the work's own steps still going: not its preview's, another work's, or one that ended", async () => {
    // Arrange
    await start('20261223T100000-implement-slice-a');
    await start('20261223T100000-fix-issue-b', { taskType: 'fix-issue', workId: undefined, issueNumber: 12 });
    await start('20261223T100000-prepare-preview-data-c', { taskType: 'prepare-preview-data' });
    await start('20261223T100000-implement-slice-d', { workId: '8' });
    await start('20261223T100000-plan-e', { taskType: 'plan' });
    await runEnded(db, '20261223T100000-plan-e', { endedAt: '2026-12-23T10:01:00.000Z', durationMs: 1, outcome: 'ok', steps: 0 });

    // Act
    const going = await workRunsGoing(db, { repo: REPO, workId: '7', issueNumber: 12 });
    const nobodys = await workRunsGoing(db, { repo: REPO });

    // Assert
    expect(going.map((r) => r.summary.runId).sort()).toEqual(['20261223T100000-fix-issue-b', '20261223T100000-implement-slice-a']);
    expect(nobodys).toEqual([]);
  });

  it('keeps who asked first, and leaves alone one that ended', async () => {
    // Arrange
    await start('20261223T100000-plan-a');
    await start('20261223T100000-plan-b');
    await runEnded(db, '20261223T100000-plan-b', { endedAt: '2026-12-23T10:01:00.000Z', durationMs: 1, outcome: 'ok', steps: 0 });

    // Act
    await askCancel(db, ['20261223T100000-plan-a', '20261223T100000-plan-b'], 'ana-dev');
    await askCancel(db, ['20261223T100000-plan-a'], 'luis-dev');

    // Assert
    expect(await cancelAskedBy(db, '20261223T100000-plan-a')).toBe('ana-dev');
    expect(await cancelAskedBy(db, '20261223T100000-plan-b')).toBeNull();
  });
});
