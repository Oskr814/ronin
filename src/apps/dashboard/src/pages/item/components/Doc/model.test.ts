import { describe, expect, it } from 'vitest';
import { withoutSlices } from './model.js';

// tone: keep, the slices' checklist as ronin writes it on GitHub (checklist.ts).
const CHECKLIST = '## Partes\n\n- [x] Parte 1: Columnas — PR: #5\n- [ ] Parte 2: Endpoint — PR: _pending_\n';

describe('withoutSlices', () => {
  it("leaves out ronin's checklist, and keeps what comes after it", () => {
    const body = `Hace falta una pestaña.\n\n${CHECKLIST}\n## Notas\n\nSin apuro.`;

    const shown = withoutSlices(body);

    expect(shown).toBe('Hace falta una pestaña.\n\n## Notas\n\nSin apuro.');
  });

  it('leaves out the one of an issue from before «Partes» too (#1208)', () => {
    // Arrange
    const body = `Hace falta una pestaña.\n\n${CHECKLIST.replace('Partes', 'Slices').replaceAll('Parte ', 'Slice ')}\n## Notas\n\nSin apuro.`;

    // Act
    const shown = withoutSlices(body);

    // Assert
    expect(shown).toBe('Hace falta una pestaña.\n\n## Notas\n\nSin apuro.');
  });

  it('keeps the section when a person wrote something else in it', () => {
    const body = `Hace falta una pestaña.\n\n${CHECKLIST}\nLa segunda puede esperar.`;

    const shown = withoutSlices(body);

    expect(shown).toBe(body);
  });

  it('keeps a body without slices as it is', () => {
    const body = 'Hace falta una pestaña.\n\n- [ ] Probarla en el teléfono';

    const shown = withoutSlices(body);

    expect(shown).toBe(body);
  });
});
