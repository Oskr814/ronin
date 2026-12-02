import { describe, expect, it } from 'vitest';
import { createDb, setDb } from '../db/db.js';
import { useTestDb } from '../db/use-test-db.js';
import { appendSettingsLog, readSettingsLog, readSettings, updateSettings } from './settings-store.js';

const entry = (n: number) => ({
  at: new Date(Date.UTC(2026, 9, 20, 10, n)).toISOString(),
  login: 'persona',
  what: `General · cosa ${n}`,
  from: String(n),
  to: String(n + 1),
});

// Ajustes in Postgres (#235, stage 2; only there since #831).
describe('settings-store', () => {
  const db = useTestDb(['settings', 'task_settings', 'claude_account_plans', 'settings_log']);

  it('reads nothing changed at first, then what was saved, and forgets what was taken out', async () => {
    expect(await readSettings()).toEqual({ values: {} });
    await updateSettings('persona', (file) => {
      file.values['portal.dailyLimit'] = 7;
      file.values['explore.timezone'] = 'America/Tegucigalpa';
      file.values['preview.prepareData'] = false;
      file.tasks = { 'fix-issue': { model: 'sonnet' }, spike: { effort: 'low' } };
      file.accounts = { contoso: { plan: 'pro' } };
    });
    expect(await readSettings()).toEqual({
      values: { 'portal.dailyLimit': 7, 'explore.timezone': 'America/Tegucigalpa', 'preview.prepareData': false },
      tasks: { 'fix-issue': { model: 'sonnet' }, spike: { effort: 'low' } },
      accounts: { contoso: { plan: 'pro' } },
    });
    await updateSettings('persona', (file) => {
      delete file.values['portal.dailyLimit'];
      file.tasks = { 'fix-issue': { model: 'haiku', effort: 'high' } };
      file.accounts = {};
    });
    const after = await readSettings();
    expect(after.values).toEqual({ 'explore.timezone': 'America/Tegucigalpa', 'preview.prepareData': false });
    expect(after.tasks).toEqual({ 'fix-issue': { model: 'haiku', effort: 'high' } });
    expect(after.accounts ?? {}).toEqual({});
  });

  it('changes nothing when the change throws', async () => {
    await updateSettings('persona', (file) => {
      file.values['portal.dailyLimit'] = 7;
    });
    await expect(
      updateSettings('persona', (file) => {
        file.values['portal.dailyLimit'] = 9;
        throw new Error('no');
      }),
    ).rejects.toThrow('no');
    expect((await readSettings()).values['portal.dailyLimit']).toBe(7);
  });

  it('takes changes one at a time, so none is lost', async () => {
    await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        updateSettings('persona', (file) => {
          file.values[`k${i}`] = i;
        }),
      ),
    );
    expect(Object.keys((await readSettings()).values).sort()).toEqual(['k0', 'k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7']);
  });

  it('keeps the record of changes, newest first and up to a limit', async () => {
    expect(await readSettingsLog()).toEqual([]);
    for (const n of [1, 2, 3]) await appendSettingsLog(entry(n));
    expect(await readSettingsLog()).toEqual([entry(3), entry(2), entry(1)]);
    expect(await readSettingsLog(2)).toEqual([entry(3), entry(2)]);
  });

  it('says who changed each one, and touches only what changed', async () => {
    await updateSettings('una', (file) => {
      file.values.a = 1;
      file.values.b = 2;
    });
    await updateSettings('otra', (file) => {
      file.values.b = 3;
    });
    const rows = await db().selectFrom('settings').select(['key', 'updated_by']).orderBy('key').execute();
    expect(rows).toEqual([
      { key: 'a', updated_by: 'una' },
      { key: 'b', updated_by: 'otra' },
    ]);
  });

  it('reads nothing changed, without stopping, when the database does not answer', async () => {
    setDb(createDb('postgres://nadie:nada@127.0.0.1:1/ninguna'));
    expect(await readSettings()).toEqual({ values: {} });
    setDb(db());
  });
});
