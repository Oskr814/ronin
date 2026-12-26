import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setDb, type Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { currentCommands, linkRun, withCommands } from './run-link.js';
import { createCommand, getCommand } from './store.js';

describe('the commands a run answers', () => {
  it('are the ones of every withCommands around it, however deep', async () => {
    expect(currentCommands()).toEqual([]);
    await withCommands(['3'], () =>
      withCommands([4], async () => {
        await Promise.resolve();
        expect(currentCommands()).toEqual(['3', '4']);
      }),
    );
    await withCommands([], async () => expect(currentCommands()).toEqual([]));
  });
});

describe.skipIf(!TEST_DATABASE_URL)('a command and the run that answers it', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => {
    setDb(null);
    await drop();
  });
  beforeEach(async () => {
    setDb(db);
    await db.deleteFrom('commands').execute();
  });

  it('keeps every run once, in order, and which was the first', async () => {
    const { command } = await createCommand(db, { repo: 'acme/web', number: 42, kind: 'preview', requestedBy: 'ana-dev' });

    await linkRun([command.id, command.id], 'run-1');
    await linkRun([command.id], 'run-2');
    await linkRun([command.id], 'run-1');

    expect(await getCommand(db, command.id)).toMatchObject({ runId: 'run-1', runIds: ['run-1', 'run-2'] });
  });
});
