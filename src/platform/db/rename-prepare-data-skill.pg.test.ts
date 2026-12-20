import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from './db.js';
import { changingSchema, TEST_DATABASE_URL, testDb } from './testing.js';
import { instructionHistory, saveInstruction } from '../agents/skills.js';

// migrations/0099_rename_prepare_data_skill.ts (#1072): what a workspace
// wrote for the skill follows it to its new name.
describe.skipIf(!TEST_DATABASE_URL)('the skill prepare-data', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  it('keeps the instructions written for preview-data, every version', async () => {
    // Arrange
    const migration = await import('./migrations/0099_rename_prepare_data_skill.js');
    await saveInstruction(db, { workspace: 'w', skill: 'preview-data', text: 'Usa la sucursal de demo.', by: 'ana' });
    await saveInstruction(db, { workspace: 'w', skill: 'preview-data', text: 'Usa la sucursal norte.', by: 'ana' });
    await saveInstruction(db, { workspace: 'w', skill: 'implement', text: 'Otra cosa.', by: 'ana' });

    // Act
    await changingSchema(() => migration.up(db as never));
    const renamed = await instructionHistory(db, 'w');
    await changingSchema(() => migration.down(db as never));
    const back = await instructionHistory(db, 'w');

    // Assert
    expect(renamed.map((i) => [i.skill, i.version])).toEqual([
      ['implement', 1],
      ['prepare-data', 2],
      ['prepare-data', 1],
    ]);
    expect(back.map((i) => i.skill)).toEqual(['implement', 'preview-data', 'preview-data']);
  });
});
