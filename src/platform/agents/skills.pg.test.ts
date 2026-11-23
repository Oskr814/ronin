import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../db/db.js';
import { TEST_DATABASE_URL, testDb } from '../db/testing.js';
import { currentInstructions, instructionHistory, saveInstruction } from './skills.js';

describe.skipIf(!TEST_DATABASE_URL)('skill_instructions (#739)', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  it('keeps every version; the same text adds none, and an empty one takes it away', async () => {
    const first = await saveInstruction(db, { workspace: 'w', skill: 'read-request', text: ' Ofrece Excel. ', by: 'ana' });
    const same = await saveInstruction(db, { workspace: 'w', skill: 'read-request', text: 'Ofrece Excel.', by: 'beto' });
    await saveInstruction(db, { workspace: 'w', skill: 'read-request', text: 'Ofrece Excel y PDF.', by: 'beto' });
    await saveInstruction(db, { workspace: 'w', skill: 'implement', text: 'x', by: 'ana' });
    await saveInstruction(db, { workspace: 'w', skill: 'implement', text: '', by: 'ana' });
    await saveInstruction(db, { workspace: 'otro', skill: 'read-request', text: 'y', by: 'ana' });

    const current = await currentInstructions(db, 'w');
    const history = await instructionHistory(db, 'w');

    expect(first).toMatchObject({ version: 1, text: 'Ofrece Excel.' });
    expect(same).toBeNull();
    expect(current.map((i) => [i.skill, i.version, i.text])).toEqual([['read-request', 2, 'Ofrece Excel y PDF.']]);
    expect(history.map((i) => [i.skill, i.version])).toEqual([
      ['implement', 2],
      ['implement', 1],
      ['read-request', 2],
      ['read-request', 1],
    ]);
  });
});
