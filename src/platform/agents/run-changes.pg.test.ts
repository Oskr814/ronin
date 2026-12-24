import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/db.js';
import { TEST_DATABASE_URL, testDb } from '../db/testing.js';
import { dropRunChanges, putRunChanges, readRunChanges, type RunFile } from './run-changes-store.js';

// What the runs going on have changed (#1345), as the dashboard reads it. Invented data.
describe.skipIf(!TEST_DATABASE_URL)('the changes of the runs going on', () => {
  let db: Db;
  let drop: () => Promise<void>;
  const file: RunFile = { path: 'src/total.ts', status: 'modified', additions: 1, deletions: 0, patch: '@@ -1 +1,2 @@\n uno\n+dos', loose: true };

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(() => drop());
  beforeEach(() => db.deleteFrom('run_changes').execute());

  it("gives the newest run's that has some, without its files to who already has them", async () => {
    // Arrange
    await putRunChanges(db, 'r1', { version: 'a', commits: 0, files: [] });
    await putRunChanges(db, 'r1', { version: 'b', commits: 2, files: [file] });

    // Act
    const read = await readRunChanges(db, ['r2', 'r1']);
    const again = await readRunChanges(db, ['r2', 'r1'], 'b');
    const nobodys = await readRunChanges(db, ['r2']);

    // Assert
    expect(read).toMatchObject({ runId: 'r1', version: 'b', commits: 2, files: [file] });
    expect(again).toMatchObject({ version: 'b', files: null });
    expect(nobodys).toBeNull();
  });

  it('goes with its run, and so does what a process that died left behind', async () => {
    // Arrange
    for (const id of ['r1', 'r2', 'old']) await putRunChanges(db, id, { version: 'a', commits: 0, files: [] });
    await db.updateTable('run_changes').set({ read_at: '2026-12-01T00:00:00Z' }).where('run_id', '=', 'old').execute();

    // Act
    await dropRunChanges(db, 'r1');

    // Assert
    expect((await db.selectFrom('run_changes').select('run_id').execute()).map((r) => r.run_id)).toEqual(['r2']);
  });
});
