import { describe, it, expect } from 'vitest';
import { compactDuration, measure, timingsLine } from '../preview/timings.js';
import type { PreviewTimings } from '../types.js';

describe('compactDuration', () => {
  it('writes milliseconds, seconds, minutes and hours short', () => {
    const ms = [850, 12_400, 165_000, 674_000, 3_780_000];

    const written = ms.map(compactDuration);

    expect(written).toEqual(['850ms', '12s', '2m45s', '11m14s', '1h03m']);
  });
});

describe('measure', () => {
  it('hands over how long it took, also when it fails', async () => {
    let t = 0;
    const now = () => t;
    const took: number[] = [];

    const value = await measure(
      async () => {
        t += 500;
        return 'listo';
      },
      (ms) => took.push(ms),
      now,
    );
    const failed = measure(
      async () => {
        t += 200;
        throw new Error('falló');
      },
      (ms) => took.push(ms),
      now,
    );

    expect(value).toBe('listo');
    await expect(failed).rejects.toThrow('falló');
    expect(took).toEqual([500, 200]);
  });
});

describe('timingsLine', () => {
  it('tells the steps that ran and every phase that happened, in one line', () => {
    const timings: PreviewTimings = {
      kind: 'start',
      at: '2026-12-15T10:00:00.000Z',
      steps: [
        { step: 'compose', ms: 165_000, outcome: 'ran' },
        { step: 'seed', ms: 0, outcome: 'skipped' },
        { step: 'baseUrl', ms: 4_000, outcome: 'ran' },
      ],
      urlMs: 197_000,
      seedCatalogMs: 319_000,
      dataAgentMs: 156_000,
      dataMs: 674_000,
    };

    const line = timingsLine(timings);

    expect(line).toBe(
      'tiempos al levantarla: pasos compose 2m45s, baseUrl 4s; URL a los 3m17s; catálogo de seeds 5m19s; agente de datos 2m36s; datos listos a los 11m14s',
    );
  });

  it('says which step failed, and when no step ran', () => {
    const failed: PreviewTimings = { kind: 'update', at: '', steps: [{ step: 'pnpm install', ms: 30_000, outcome: 'failed' }] };
    const none: PreviewTimings = { kind: 'resume', at: '', steps: [], urlMs: 900 };

    const lines = [timingsLine(failed), timingsLine(none)];

    expect(lines).toEqual(['tiempos al actualizarla: pasos pnpm install 30s (falló)', 'tiempos al reanudarla: sin pasos; URL a los 900ms']);
  });
});
