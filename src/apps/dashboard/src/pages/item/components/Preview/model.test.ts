import { describe, it, expect } from 'vitest';
import { crashText, elapsed, timingRows, totalOf, type Timings } from './model.js';

describe('elapsed', () => {
  it('writes milliseconds, seconds, minutes and hours in words', () => {
    const ms = [850, 12_400, 120_000, 165_000, 3_600_000, 3_780_000];

    const written = ms.map(elapsed);

    expect(written).toEqual(['850 ms', '12 s', '2 min', '2 min 45 s', '1 h', '1 h 3 min']);
  });
});

describe('timingRows', () => {
  const timings: Timings = {
    kind: 'update',
    at: '2026-12-15T10:00:00.000Z',
    steps: [
      { step: 'compose', ms: 0, outcome: 'skipped' },
      { step: 'pnpm install', ms: 12_000, outcome: 'ran' },
      { step: 'baseUrl', ms: 3_000, outcome: 'ran' },
    ],
    urlMs: 16_000,
    dataDeltaMs: 20_000,
  };

  it('lists the steps, then the phases that happened', () => {
    const rows = timingRows(timings);

    expect(rows.map((r) => [r.label, r.ms, r.state, r.note])).toEqual([
      ['compose', undefined, 'pending', 'no corrió'],
      ['pnpm install', 12_000, 'ok', undefined],
      ['La aplicación responde', 3_000, 'ok', undefined],
      ['URL lista', 16_000, 'ok', 'desde el inicio'],
      ['Revisión de los commits nuevos', 20_000, 'ok', undefined],
    ]);
  });

  it('marks a step that failed', () => {
    const failed: Timings = { kind: 'update', at: '', steps: [{ step: 'pnpm install', ms: 30_000, outcome: 'failed' }] };

    const [row] = timingRows(failed);

    expect(row).toMatchObject({ state: 'crit', note: 'falló', ms: 30_000 });
  });

  it('counts the total until the data, or until the URL without it', () => {
    const totals = [totalOf(timings), totalOf({ ...timings, dataMs: 60_000 }), totalOf({ ...timings, urlMs: undefined })];

    expect(totals).toEqual([16_000, 60_000, undefined]);
  });
});

describe('crashText', () => {
  it('says why the service went down and whether it is up again', () => {
    const crash = { service: 'api', exitCode: 1, oom: true, at: '', again: false };

    const texts = [crash, { ...crash, oom: false, again: true }].map(crashText);

    expect(texts).toEqual([
      'El servicio `api` se cayó por falta de memoria, y ronin lo volvió a arrancar.',
      'El servicio `api` se cayó con el código 1, y se volvió a caer después de arrancarlo otra vez.',
    ]);
  });
});
