import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { autoMergeOf, autoMergePrs, importAutoMerge, importSpecStates, setAutoMergeFlag, setSpecPrState, specPrStateOf, specPrStates } from '../pr-flags.js';

// What ronin decides about a pull request outside the code contract (#970):
// its auto-merge and a spec's state, by repo and number, in place of the
// labels and the assignee on GitHub.
describe.skipIf(!TEST_DATABASE_URL)("a pull request's flags in the model", () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  const REPO = 'northwind/shoppingcart';

  it('turns auto-merge on and off, by repo, and keeps who turned it on', async () => {
    // Arrange
    await setAutoMergeFlag(db, REPO, 10, true, 'ana-dev');
    await setAutoMergeFlag(db, REPO, 11, true, null);
    await setAutoMergeFlag(db, 'contoso/contoso', 12, true, null);

    // Act
    await setAutoMergeFlag(db, REPO, 11, false, null);
    const on = await autoMergePrs(db, REPO);
    const row = await db.selectFrom('pr_flags').select('auto_merge_by').where('repo', '=', REPO).where('pr', '=', 10).executeTakeFirstOrThrow();

    // Assert
    expect([...on]).toEqual([10]);
    expect(row.auto_merge_by).toBe('ana-dev');
    expect(await autoMergeOf(db, REPO, 11)).toBe(false);
    expect(await autoMergeOf(db, REPO, 99)).toBe(false);
  });

  it("keeps a spec's state apart from its auto-merge, and forgets it", async () => {
    // Arrange
    await setSpecPrState(db, REPO, 10, 'ready');
    await setSpecPrState(db, REPO, 20, 'ready');

    // Act
    await setSpecPrState(db, REPO, 20, 'in-progress');
    await setSpecPrState(db, REPO, 21, 'ready');
    await setSpecPrState(db, REPO, 21, null);

    // Assert
    expect(await specPrStates(db, REPO)).toEqual(
      new Map([
        [10, 'ready'],
        [20, 'in-progress'],
      ]),
    );
    expect(await autoMergeOf(db, REPO, 10)).toBe(true);
    expect(await specPrStateOf(db, REPO, 21)).toBeNull();
  });

  it('brings what the labels said, never over what the model already decided', async () => {
    // Arrange
    await setAutoMergeFlag(db, REPO, 30, false, null);
    await setSpecPrState(db, REPO, 31, 'done');

    // Act
    await importAutoMerge(db, REPO, [30, 32]);
    await importSpecStates(
      db,
      REPO,
      new Map([
        [31, 'ready'],
        [32, 'blocked'],
      ]),
    );

    // Assert
    expect(await autoMergeOf(db, REPO, 30)).toBe(false);
    expect(await autoMergeOf(db, REPO, 32)).toBe(true);
    expect(await specPrStateOf(db, REPO, 31)).toBe('done');
    expect(await specPrStateOf(db, REPO, 32)).toBe('blocked');
  });
});
