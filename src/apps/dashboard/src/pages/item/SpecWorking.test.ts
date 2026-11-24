// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { elapsed, going, phraseAt } from './SpecWorking.js';
import { addedText } from './files/SpecFiles.js';

describe('what ronin is doing while it answers a spec (#772)', () => {
  it('says the step going on as an action in progress', () => {
    // Act
    const steps = ['Leyó src/app.ts', 'Editó spec.md', 'Escribió design.md', 'Buscó «total»', 'Pensando'].map(going);

    // Assert
    expect(steps).toEqual(['Leyendo src/app.ts', 'Editando spec.md', 'Escribiendo design.md', 'Buscando «total»', 'Pensando']);
  });

  it('changes its phrase every few seconds between steps, and counts the time', () => {
    // Act
    const phrases = new Set([0, 3_600, 7_200, 10_800].map(phraseAt));

    // Assert
    expect(phrases.size).toBe(4);
    expect(elapsed(42_400)).toBe('42 s');
    expect(elapsed(72_000)).toBe('1 min 12 s');
  });
});

describe("a new file of a spec's draft", () => {
  it('is the lines its patch adds', () => {
    // Act
    const text = addedText('@@ -0,0 +1,3 @@\n+# Diseño\n+\n+```mermaid');

    // Assert
    expect(text).toBe('# Diseño\n\n```mermaid');
  });
});
