import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'kysely';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';

let db: Db | null = null;
vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<object>()), getDb: () => db }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
const config = { appsMaxUp: 3 };
vi.mock('@platform/config/config.js', () => ({ config }));

const { appsUp, takeAppTurn, withAppTurn } = await import('../budget.js');

const previewUp = (pr: number, status = 'up') =>
  db!
    .insertInto('pr_previews')
    .values({ repo: 'northwind/shoppingcart', pr, status, dir: `/w/workshop-${pr}`, state: JSON.stringify({}) })
    .execute();

describe.skipIf(!TEST_DATABASE_URL)('the budget of apps up', () => {
  let drop: () => Promise<void>;

  beforeAll(async () => {
    let made: Db;
    ({ db: made, drop } = await testDb());
    db = made;
  });

  afterAll(async () => {
    await drop?.();
  });

  beforeEach(async () => {
    await db!.deleteFrom('pr_previews').execute();
    await db!.deleteFrom('locks').execute();
    config.appsMaxUp = 3;
  });

  it('gives turns while the previews up and the turns held leave room', async () => {
    // Arrange
    await previewUp(1);
    await previewUp(2, 'paused');

    // Act
    const first = await takeAppTurn('prototipo 1', { timeoutMs: 0 });
    const second = await takeAppTurn('prototipo 2', { timeoutMs: 0 });
    const third = await takeAppTurn('prototipo 3', { timeoutMs: 0 });

    // Assert
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(third).toBeNull();
    expect(await appsUp()).toEqual({ previews: 1, others: 2 });
  });

  it('waits for a turn until one is released', async () => {
    // Arrange
    config.appsMaxUp = 1;
    const held = (await takeAppTurn('prototipo 1', { timeoutMs: 0 }))!;
    const onWait = vi.fn();
    setTimeout(() => void held.release(), 50);

    // Act
    const turn = await takeAppTurn('reproducción 2', { intervalMs: 20, timeoutMs: 5000, onWait });

    // Assert
    expect(turn).not.toBeNull();
    expect(onWait).toHaveBeenCalledTimes(1);
  });

  it('frees a turn whose lease ran out', async () => {
    // Arrange
    config.appsMaxUp = 1;
    await takeAppTurn('prototipo 1', { timeoutMs: 0 });
    await sql`update locks set lease_until = now() - interval '1 second' where scope = 'apps'`.execute(db!);

    // Act
    const turn = await takeAppTurn('prototipo 2', { timeoutMs: 0 });

    // Assert
    expect(turn).not.toBeNull();
  });

  it('runs fn in a turn and releases it, or throws without one', async () => {
    // Arrange
    config.appsMaxUp = 1;

    // Act
    const result = await withAppTurn('exploración webapp', async () => (await appsUp()).others);
    await previewUp(3);
    const refused = withAppTurn('exploración webapp', async () => 0, { timeoutMs: 0 });

    // Assert
    expect(result).toBe(1);
    await expect(refused).rejects.toThrow('no hubo lugar');
    expect(await appsUp()).toEqual({ previews: 1, others: 0 });
  });
});
