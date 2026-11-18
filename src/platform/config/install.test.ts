import { describe, expect, it } from 'vitest';
import { PRESETS, settingsFrom } from './install.js';

// What an installation reaches and how it works (#617): its preset, and each
// setting over it.
describe('settingsFrom', () => {
  it('takes the team preset unset, and the personal one by RONIN_PRESET or its old name, RONIN_MODE', () => {
    expect(settingsFrom({})).toEqual({ preset: 'team', ...PRESETS.team });
    expect(settingsFrom({ RONIN_PRESET: 'personal' })).toEqual({ preset: 'personal', ...PRESETS.personal });
    expect(settingsFrom({ RONIN_MODE: 'personal' })).toEqual({ preset: 'personal', ...PRESETS.personal });
    expect(settingsFrom({ RONIN_PRESET: 'team', RONIN_MODE: 'personal' }).preset).toBe('team');
  });

  it('sets each setting over its preset', () => {
    const one = settingsFrom({ RONIN_PRESET: 'team', RONIN_PEOPLE: 'one', RONIN_PROBE: 'yes', RONIN_WEBHOOKS: 'false', RONIN_PREVIEWS: 'local' });

    expect(one).toEqual({ ...PRESETS.team, preset: 'team', people: 'one', probe: true, webhooks: false, previews: 'local' });
    expect(settingsFrom({ RONIN_PRESET: 'personal', RONIN_OWN_ACCOUNT: '0', RONIN_TAKES: 'everything' })).toMatchObject({
      ownAccount: false,
      takes: 'everything',
    });
  });

  it('says which value is wrong and what it can be', () => {
    expect(() => settingsFrom({ RONIN_PRESET: 'equipo' })).toThrow('RONIN_PRESET inválido: equipo (vale personal o team)');
    expect(() => settingsFrom({ RONIN_TAKES: 'todo' })).toThrow('RONIN_TAKES inválido');
    expect(() => settingsFrom({ RONIN_PROBE: 'quizás' })).toThrow('RONIN_PROBE inválido');
  });
});
