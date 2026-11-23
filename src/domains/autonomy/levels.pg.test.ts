import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { LevelError, levelOf, listLevels, lowerLevel, setLevel } from './levels.js';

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
});
