import { describe, expect, it } from 'vitest';
import { elapsed, going, phraseAt } from './Working.js';

describe('what ronin is doing while it answers (#772, #964)', () => {
  it('says the step going on as an action in progress', () => {
    // Act
    const steps = ['Leyó src/app.ts', 'Editó spec.md', 'Escribió design.md', 'Buscó «total»', 'Pensando'].map(going);

    // Assert
    expect(steps).toEqual(['Leyendo src/app.ts', 'Editando spec.md', 'Escribiendo design.md', 'Buscando «total»', 'Pensando']);
  });

  it('changes its phrase every few seconds between steps, and counts the time', () => {
    // Act
    const phrases = new Set([0, 3_600, 7_200, 10_800].map((ms) => phraseAt(ms)));

    // Assert
    expect(phrases.size).toBe(4);
    expect(elapsed(42_400)).toBe('42 s');
    expect(elapsed(72_000)).toBe('1 min 12 s');
  });
});
