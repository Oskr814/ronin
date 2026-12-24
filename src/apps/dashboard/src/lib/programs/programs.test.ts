import { describe, expect, it } from 'vitest';
import { heard, moved, still } from './progress.js';
import { amountText, leftText, retryText, type Going } from './text.js';

// How an install is shown (#1381).

const MB = 1e6;
const at = (over: Partial<Going>): Going => ({ step: 'installing', got: 26 * MB, bytes: 130 * MB, elapsedMs: 30_000, quietMs: 0, ...over });

describe('how an install goes, in words', () => {
  it('says how much is left by its pace, and not at the start nor at the very end', () => {
    expect(leftText(at({}))).toBe('quedan 2 min');
    expect(leftText(at({ got: 65 * MB }))).toBe('quedan 30 s');
    expect(leftText(at({ got: 60 * MB, elapsedMs: 50_000 }))).toBe('queda 1 min');
    expect(leftText(at({ elapsedMs: 1_000 }))).toBe('');
    expect(leftText(at({ got: 125 * MB }))).toBe('');
  });

  it('says it waits when no data comes, and that it checks at the end', () => {
    expect(amountText(at({}))).toBe('26 de 130 MB · quedan 2 min');
    expect(amountText(at({ quietMs: 4_000 }))).toBe('26 de 130 MB · esperando la conexión…');
    expect(amountText(at({}), 26 * MB, true)).toBe('quedan 2 min');
    expect(amountText(at({ step: 'checking' }))).toBe('Comprobando…');
  });

  it('says when it tries again', () => {
    expect(retryText('2026-12-24T12:04:00Z', Date.parse('2026-12-24T12:00:30Z'))).toBe('Se vuelve a intentar solo en 4 min.');
    expect(retryText('2026-12-24T12:04:00Z', Date.parse('2026-12-24T12:05:00Z'))).toBe('Se vuelve a intentar solo en un momento.');
    expect(retryText(null, 0)).toBe('');
  });
});

describe('the bar', () => {
  it('goes after uneven pieces without jumping, stopping or going back', () => {
    let m = still(0, 0);
    const speeds: number[] = [];
    const pieces = [5, 14, 6, 11, 9, 13, 5, 12];

    let got = 0;
    for (let frame = 1; frame <= 60 * 8; frame++) {
      const now = frame * (1000 / 60);
      if (frame % 30 === 0) m = heard(m, (got += pieces[(frame / 30) % pieces.length]!), now);
      const before = m.shown;
      m = moved(m, now, 1 / 60);
      if (frame > 90) speeds.push((m.shown - before) * 60);
    }

    expect(Math.min(...speeds)).toBeGreaterThan(3);
    // Between a frame and the next, the speed barely changes.
    expect(Math.max(...speeds.slice(1).map((s, i) => Math.abs(s - speeds[i]!)))).toBeLessThan(3);
  });
});
