import { describe, expect, it } from 'vitest';
import { MANIFEST_HISTORY_MAX, revertTo, withVersion } from '../manifest-store.js';

// The versions of the manifest ronin keeps (#925): who, why and when, a
// bounded history, and going back. Invented data.

const v = (n: number, by = 'ronin') => ({ text: `{"n": ${n}}`, by, at: `2026-12-${String(n).padStart(2, '0')}T10:00:00.000Z`, why: `versión ${n}` });

describe('withVersion', () => {
  it('makes the first version with no history', () => {
    const kept = withVersion(undefined, v(1));

    expect(kept).toEqual(v(1));
  });

  it('keeps the one before first in the history, without its own history', () => {
    const two = withVersion(withVersion(undefined, v(1)), v(2, 'ana-dev'));

    const three = withVersion(two, v(3));

    expect(three).toEqual({ ...v(3), history: [v(2, 'ana-dev'), v(1)] });
  });

  it('is no new version when the text is the same', () => {
    const current = withVersion(undefined, v(1));

    const same = withVersion(current, { ...v(1), at: '2026-12-31T00:00:00.000Z', why: 'otra vez' });

    expect(same).toBe(current);
  });

  it(`keeps the last ${MANIFEST_HISTORY_MAX} earlier versions`, () => {
    let kept = withVersion(undefined, v(1));

    for (let n = 2; n <= MANIFEST_HISTORY_MAX + 5; n++) kept = withVersion(kept, v(n));

    expect(kept.history).toHaveLength(MANIFEST_HISTORY_MAX);
    expect(kept.history?.[0]).toEqual(v(MANIFEST_HISTORY_MAX + 4));
    expect(kept.history?.at(-1)).toEqual(v(5));
  });
});

describe('revertTo', () => {
  it('goes back to an earlier version as a new one, keeping the current in the history', () => {
    const current = withVersion(withVersion(undefined, v(1)), v(2));

    const back = revertTo(current, v(1).at, 'jefa', new Date('2026-12-15T09:00:00.000Z'));

    expect(back).toMatchObject({ text: v(1).text, by: 'jefa', at: '2026-12-15T09:00:00.000Z', why: 'Volver a la versión del 2026-12-01' });
    expect(back.history?.map((h) => h.text)).toEqual([v(2).text, v(1).text]);
  });

  it('refuses a version that is no longer in the history', () => {
    const current = withVersion(undefined, v(1));

    const revert = () => revertTo(current, '2020-01-01T00:00:00.000Z', 'jefa');

    expect(revert).toThrow(/ya no está en el historial/);
  });
});
