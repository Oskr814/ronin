import { describe, it, expect, vi } from 'vitest';

vi.mock('../logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));

const { applySettings, invalidValue, settingDef, settingsView, SETTINGS } = await import('./settings.js');

const target = () => ({ dashboard: { sessionDays: 0 }, portal: { dailyLimit: 0, sessionDays: 0 } });

describe('applySettings', () => {
  it("puts the dashboard's value over the default, and .env doesn't count (#840)", () => {
    const config = target();
    process.env.DASHBOARD_SESSION_DAYS = '14';

    applySettings(config, { values: { 'portal.dailyLimit': 8 } });
    delete process.env.DASHBOARD_SESSION_DAYS;

    expect(config.portal.dailyLimit).toBe(8);
    expect(config.dashboard.sessionDays).toBe(7);
    expect(config.portal.sessionDays).toBe(30);
  });

  it("goes back to the default once the dashboard's value is gone", () => {
    const config = target();
    applySettings(config, { values: { 'portal.dailyLimit': 8 } });

    applySettings(config, { values: {} });

    expect(config.portal.dailyLimit).toBe(5);
  });

  it('ignores a saved value out of range and uses the default', () => {
    const config = target();

    applySettings(config, { values: { 'portal.dailyLimit': 1000 } });

    expect(config.portal.dailyLimit).toBe(5);
  });

  it('ignores a key that is no longer a setting, and keeps only valid task choices', () => {
    const config: Record<string, unknown> = { dashboard: {}, portal: {} };

    applySettings(config, {
      values: { 'agent.model': 'haiku', 'retry.e2e': 9 },
      tasks: { plan: { model: 'sonnet', effort: 'nope' }, inventada: { model: 'opus' } },
    });

    expect(config).not.toHaveProperty('agentModel');
    expect(config).not.toHaveProperty('e2eRetryLimit');
    expect(config.taskOverrides).toEqual({ plan: { model: 'sonnet' } });
  });
});

describe('settingsView', () => {
  it('says where each value comes from, and what it would be without the dashboard', () => {
    const view = settingsView({ values: { 'portal.dailyLimit': 8 } });

    expect(view.find((s) => s.key === 'portal.dailyLimit')).toMatchObject({ value: 8, source: 'tablero', base: 5 });
    expect(view.find((s) => s.key === 'portal.sessionDays')).toMatchObject({ value: 30, source: 'defecto', base: 30 });
  });
});

describe('values', () => {
  it('takes only whole numbers in range', () => {
    const def = settingDef('portal.dailyLimit')!;

    expect(invalidValue(def, 3)).toBeNull();
    expect(invalidValue(def, 2.5)).toMatch(/entero/);
    expect(invalidValue(def, '3')).toMatch(/entero/);
    expect(invalidValue(def, 101)).toMatch(/entre 0 y 100/);
  });

  it("are General's, the chat's, and the two of previews that go with #835", () => {
    const keys = SETTINGS.map((s) => s.key);

    expect(keys).toEqual([
      'dashboard.sessionDays',
      'portal.dailyLimit',
      'portal.priorityDailyLimit',
      'portal.sessionDays',
      'portal.remindHours',
      'portal.expireHours',
      'tick.intervalMinutes',
      'tick.concurrency',
      'chat.maxLive',
      'explore.timezone',
      'explore.nightWindow',
      'explore.functionsPerNight',
      'preview.prepareData',
      'preview.prepareDataAlways',
      'preview.ttlMinutes',
      'preview.maxPerWorkspace',
      'apps.maxUp',
    ]);
  });
});
