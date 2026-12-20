import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';

// The variables of a preview (#1162), on a real database: sealed, opened
// only for its own PR, and gone with it.

const REPO = 'northwind/shoppingcart';
const VALUE = 'valor-reconocible-7f3a9';
let db: Db | null = null;
const config = { connectionsKey: 'clave-de-prueba' };
const said: string[] = [];

vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<object>()), getDb: () => db }));
vi.mock('@platform/config/config.js', () => ({ config }));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart' }) }));
vi.mock('@platform/logger.js', () => ({
  log: { info: (text: string) => void said.push(text), error: (text: string, error?: unknown) => void said.push(`${text} ${String(error ?? '')}`) },
}));

const { changePreviewVars, dropPreviewVars, listPreviewVars, readPreviewVars, sweepPreviewVars } = await import('../preview-vars.js');

const set = (...pairs: Array<[string, string]>) => ({ set: pairs.map(([name, value]) => ({ name, value })), remove: [] });

describe.skipIf(!TEST_DATABASE_URL)('the variables of a preview', () => {
  let drop: () => Promise<void>;

  beforeAll(async () => {
    const made = await testDb();
    db = made.db;
    drop = made.drop;
  });

  afterAll(async () => {
    await drop();
  });

  beforeEach(async () => {
    config.connectionsKey = 'clave-de-prueba';
    said.length = 0;
    await db!.deleteFrom('preview_vars').execute();
    await db!.deleteFrom('pr_previews').execute();
  });

  it('keeps each value sealed, and only the worker opens it', async () => {
    // Act
    await changePreviewVars(7, set(['API_TOKEN', VALUE]), 'persona');

    // Assert
    const rows = await db!.selectFrom('preview_vars').selectAll().execute();
    expect(JSON.stringify(rows)).not.toContain(VALUE);
    expect(JSON.stringify(rows)).not.toContain(Buffer.from(VALUE).toString('base64url').slice(0, 12));
    expect(await listPreviewVars(7)).toEqual([{ name: 'API_TOKEN', by: 'persona', at: expect.any(String) }]);
    expect((await readPreviewVars(7)).vars).toEqual({ API_TOKEN: VALUE });
    expect(said.join()).toContain('API_TOKEN');
    expect(said.join()).not.toContain(VALUE);
  });

  it('does not open one moved to another PR, nor with another key', async () => {
    // Arrange
    await changePreviewVars(7, set(['API_TOKEN', VALUE]), 'persona');
    await db!.updateTable('preview_vars').set({ pr: 8 }).execute();

    // Act
    const moved = await readPreviewVars(8);
    await db!.updateTable('preview_vars').set({ pr: 7 }).execute();
    config.connectionsKey = 'otra-clave';
    const otherKey = await readPreviewVars(7);

    // Assert
    expect([moved.vars, otherKey.vars]).toEqual([{}, {}]);
  });

  it('replaces and removes, and each change is another version', async () => {
    // Arrange
    await changePreviewVars(7, set(['A', 'uno'], ['B', 'dos']), 'persona');
    const first = await readPreviewVars(7);

    // Act
    await changePreviewVars(7, { set: [{ name: 'A', value: 'uno' }], remove: ['B'] }, 'otra');

    // Assert
    const second = await readPreviewVars(7);
    expect(second.vars).toEqual({ A: 'uno' });
    expect(second.version).not.toBe(first.version);
  });

  it.each([
    [['PATH', VALUE], 'PATH la usa ronin'],
    [['1MAL', VALUE], 'solo letras, números'],
    [['API_TOKEN', ''], 'Falta el valor de API_TOKEN'],
    [['API_TOKEN', `${VALUE}\0`], 'El valor de API_TOKEN no se puede usar'],
  ] as Array<[[string, string], string]>)('refuses %j without saying its value', async (pair, why) => {
    // Act
    const refused = await changePreviewVars(7, set(pair), 'persona').catch((error: Error) => error.message);

    // Assert
    expect(refused).toContain(why);
    expect(refused).not.toContain(VALUE);
    expect(await listPreviewVars(7)).toEqual([]);
  });

  it('keeps none without a key to seal them with', async () => {
    // Arrange
    config.connectionsKey = '';

    // Act & Assert
    await expect(changePreviewVars(7, set(['API_TOKEN', VALUE]), 'persona')).rejects.toThrow('RONIN_CONNECTIONS_KEY');
  });

  it('deletes the ones of its PR, and the ones no preview uses after a day', async () => {
    // Arrange
    for (const pr of [7, 8, 9]) await changePreviewVars(pr, set(['A', 'uno']), 'persona');
    await db!.insertInto('pr_previews').values({ repo: REPO, pr: 8, status: 'paused', dir: '/w', state: '{}' }).execute();

    // Act
    await dropPreviewVars(7);
    await sweepPreviewVars();
    const soon = await db!.selectFrom('preview_vars').select('pr').orderBy('pr').execute();
    await sweepPreviewVars(new Date(Date.now() + 25 * 60 * 60_000));

    // Assert
    expect(soon.map((r) => r.pr)).toEqual([8, 9]);
    expect((await db!.selectFrom('preview_vars').select('pr').execute()).map((r) => r.pr)).toEqual([8]);
  });
});
