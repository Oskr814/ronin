import { describe, expect, it } from 'vitest';
import type { ChangedFile } from '@platform/integrations/contract/code-content.js';
import { isTrivial, jsonOf, parseLight } from '../light.js';

const file = (path: string, patch: string, additions = 1, deletions = 0): ChangedFile =>
  ({ path, status: 'modified', additions, deletions, patch }) as ChangedFile;

const LOGIC = file('src/orders.ts', '@@ -1,2 +1,6 @@\n const a = 1;\n-const b = 2;\n+const b = 3;\n+const c = 4;\n+const d = 5;\n+const e = 6;', 4, 1);
const IMPORTS = file(
  'src/ui.tsx',
  '@@ -1,1 +1,6 @@\n-import { a } from "./a";\n+import { a, b } from "./a";\n+import { c } from "./c";\n+import { d } from "./d";\n+import { e } from "./e";\n+import { f } from "./f";\n x();',
  5,
  1,
);
const SMALL = file('README.md', '@@ -1,1 +1,2 @@\n Hola\n+Una línea más', 1, 0);
const FILES = [IMPORTS, SMALL, LOGIC];

describe('the light presentation', () => {
  it('folds a file of imports only or of a few lines, from its diff', () => {
    expect([isTrivial(LOGIC), isTrivial(IMPORTS), isTrivial(SMALL)]).toEqual([false, true, true]);
  });

  it('reads the JSON bare, fenced or with words around it', () => {
    expect(jsonOf('{"a":1}')).toEqual({ a: 1 });
    expect(jsonOf('Aquí va:\n```json\n{"a":2}\n```')).toEqual({ a: 2 });
    expect(jsonOf('Listo: {"a":3} y nada más')).toEqual({ a: 3 });
    expect(() => jsonOf('no sé')).toThrow(/JSON/);
  });

  it('puts every file by category, the ones left out under other', () => {
    const reply = JSON.stringify({
      summary: ['El problema.', 'La solución.'],
      files: [
        { path: 'src/orders.ts', category: 'logic', summary: 'Cambia los valores.' },
        { path: 'README.md', category: 'docs', summary: 'Una línea.' },
        { path: 'src/fuera.ts', category: 'logic', summary: 'No está.' },
      ],
    });

    const p = parseLight(reply, FILES);

    expect(p.summary).toEqual(['El problema.', 'La solución.']);
    expect(p.files.map((f) => [f.path, f.category, f.trivial])).toEqual([
      ['src/orders.ts', 'logic', false],
      ['README.md', 'docs', true],
      ['src/ui.tsx', 'other', true],
    ]);
    expect(p.dropped).toEqual(['archivo "src/fuera.ts": el pull request no lo cambia']);
  });

  it('keeps a finding on its lines only if they are in the diff, else on its file', () => {
    const reply = JSON.stringify({
      findings: [
        { path: 'src/orders.ts', from: 2, to: 3, kind: 'risk', title: 'El límite', text: 'Puede pasarse.' },
        { path: 'src/orders.ts', from: 40, to: 41, kind: 'decision', title: 'Lejos', text: 'No está en el diff.' },
        { path: 'src/orders.ts', from: 2, kind: 'opinión', title: 'Sin tipo', text: 'x' },
        { path: 'src/orders.ts', from: 2, old: true, kind: 'alternative', title: 'Lo de antes', text: 'Se descartó.' },
      ],
    });

    const p = parseLight(reply, FILES);

    expect(p.findings).toEqual([
      { path: 'src/orders.ts', from: 2, to: 3, kind: 'risk', title: 'El límite', text: 'Puede pasarse.' },
      { path: 'src/orders.ts', kind: 'decision', title: 'Lejos', text: 'No está en el diff.' },
      { path: 'src/orders.ts', from: 2, to: 2, old: true, kind: 'decision', title: 'Lo de antes', text: 'Se descartó.' },
    ]);
    expect(p.dropped).toHaveLength(2);
  });

  it('keeps the piece of the line a finding is about only if it is written there', () => {
    const reply = JSON.stringify({
      findings: [
        { path: 'src/orders.ts', from: 2, kind: 'bug', snippet: ' b = 3 ', title: 'El valor', text: 'Cambia el total.' },
        { path: 'src/orders.ts', from: 3, kind: 'bug', snippet: 'c = 40', title: 'Otro valor', text: 'No está así.' },
        { path: 'src/orders.ts', from: 1, old: true, kind: 'shortcut', snippet: 'a = 1', title: 'Lo de antes', text: 'Sigue.' },
      ],
    });

    const p = parseLight(reply, FILES);

    expect(p.findings.map((f) => [f.title, f.snippet])).toEqual([
      ['El valor', 'b = 3'],
      ['Otro valor', undefined],
      ['Lo de antes', 'a = 1'],
    ]);
    expect(p.dropped).toEqual(['hallazgo "Otro valor": su fragmento no está en la línea 3, queda la línea entera']);
  });

  it('keeps the eight gravest, in the agent’s order within a kind, and leaves out what the code covers', () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ path: 'src/orders.ts', from: 2, kind: 'shortcut', title: `Atajo ${i}`, text: 'Rápido.' }));
    const reply = JSON.stringify({
      findings: [
        ...many,
        { path: 'src/orders.ts', from: 3, kind: 'decision', title: 'Decisión', text: 'Se eligió.' },
        { path: 'src/orders.ts', from: 4, kind: 'bug', title: 'Error', text: 'Falla.' },
        { path: 'src/orders.ts', from: 5, kind: 'covered', title: 'Cubierto', text: 'Ya está.' },
        { path: 'src/orders.ts', from: 5, kind: 'untested', title: 'Sin probar', text: 'Nadie lo probó.' },
      ],
    });

    const p = parseLight(reply, FILES);

    expect(p.findings.map((f) => `${f.kind}: ${f.title}`)).toEqual([
      'bug: Error',
      'risk: Sin probar',
      'decision: Decisión',
      'shortcut: Atajo 0',
      'shortcut: Atajo 1',
      'shortcut: Atajo 2',
      'shortcut: Atajo 3',
      'shortcut: Atajo 4',
    ]);
    expect(p.dropped).toContain('hallazgo "Cubierto": «abordado» no es un hallazgo');
    expect(p.dropped.filter((d) => d.includes('pasa del tope de 8'))).toHaveLength(4);
  });

  it('keeps which findings are about what the person asked to look at (#1149)', () => {
    // Arrange
    const reply = JSON.stringify({
      findings: [
        { path: 'src/orders.ts', from: 2, kind: 'bug', title: 'La fecha', text: 'Vence un día antes.', focus: true },
        { path: 'src/orders.ts', from: 3, kind: 'risk', title: 'Otro', text: 'Nada que ver.', focus: 'sí' },
      ],
    });

    // Act
    const p = parseLight(reply, FILES);

    // Assert
    expect(p.findings.map((f) => [f.title, f.focus])).toEqual([
      ['La fecha', true],
      ['Otro', undefined],
    ]);
  });

  it('keeps the suggested questions on a file of the PR, up to five', () => {
    const asked = Array.from({ length: 7 }, (_, i) => ({ question: `¿Pregunta ${i}?`, path: 'src/orders.ts', from: 3, to: 4 }));
    const reply = JSON.stringify({ questions: [{ question: '¿Y este?', path: 'src/fuera.ts' }, ...asked] });

    const p = parseLight(reply, FILES);

    expect(p.questions).toHaveLength(5);
    expect(p.questions[0]).toEqual({ question: '¿Pregunta 0?', path: 'src/orders.ts', from: 3, to: 4 });
  });
});
