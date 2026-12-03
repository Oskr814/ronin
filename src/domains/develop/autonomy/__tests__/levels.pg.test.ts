import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { LevelError, levelOf, listLevels, lowerLevel, setLevel, setTacitHours, tacitWindowOf } from '../levels.js';

describe.skipIf(!TEST_DATABASE_URL)('autonomy_levels (#739)', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());
  const at = { repo: 'northwind/shoppingcart', app: 'backoffice', scope: 'A1' as const };

  it('is review until a person raises it, and ronin lowers it one step', async () => {
    expect(await levelOf(db, at)).toBe('review');

    await setLevel(db, { ...at, level: 'free', by: 'ana' });
    const lowered = await lowerLevel(db, at, 'alguien lo frenó');

    expect(lowered).toBe('tacit');
    expect(await listLevels(db, ['northwind/shoppingcart'])).toEqual([
      { ...at, level: 'tacit', since: expect.any(String), by: 'ronin', why: 'alguien lo frenó' },
    ]);
  });

  it('refuses a level above the ceiling, and has nothing to lower at review', async () => {
    await expect(setLevel(db, { ...at, scope: 'A3', level: 'free', by: 'ana' })).rejects.toThrow(LevelError);
    expect(await lowerLevel(db, { ...at, scope: 'A2' }, 'x')).toBeNull();
  });

  it('waits 24 hours at tacit unless its scope says otherwise, and keeps it through a level change', async () => {
    const a3 = { ...at, scope: 'A3' as const };
    await setLevel(db, { ...a3, level: 'tacit', by: 'ana' });
    const before = await tacitWindowOf(db, a3);

    await setTacitHours(db, a3, 6);
    await setLevel(db, { ...a3, level: 'shadow', by: 'ana' });
    await setLevel(db, { ...a3, level: 'tacit', by: 'ana' });

    expect(before).toBe(24 * 3600_000);
    expect(await tacitWindowOf(db, a3)).toBe(6 * 3600_000);
    expect((await listLevels(db, [a3.repo])).find((l) => l.scope === 'A3')?.tacitHours).toBe(6);
  });

  it('refuses a window out of range, or on a scope that is not at tacit', async () => {
    await expect(setTacitHours(db, { ...at, scope: 'A3' }, 0)).rejects.toThrow(LevelError);
    await expect(setTacitHours(db, { ...at, scope: 'A3' }, 1.5)).rejects.toThrow(LevelError);
    await expect(setTacitHours(db, { ...at, scope: 'A2' }, 6)).rejects.toThrow(LevelError);
  });
});
