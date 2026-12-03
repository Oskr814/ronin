import { describe, it, expect } from 'vitest';
import type { PrFile } from '@platform/github/github.js';
import { missingLines, parsePresentation } from '../parts.js';
import { isCommentLine, numberedDiff, rowsOf } from '../diff.js';

// A file whose lines 1–2 stay, 3 is replaced (old 3 → new 3–4), and a
// comment and a blank line come with the new code.
const SERVICE: PrFile = {
  path: 'src/orders/service.ts',
  status: 'modified',
  additions: 5,
  deletions: 1,
  patch: [
    '@@ -1,4 +1,8 @@',
    ' import { db } from "./db";',
    ' ',
    '-const LIMIT = 10;',
    '+// Cuántos pedidos por página.',
    '+const LIMIT = 25;',
    '+const MAX_PAGES = 4;',
    '+',
    '+export const pages = (n: number) => Math.min(MAX_PAGES, Math.ceil(n / LIMIT));',
    ' export function list() {',
  ].join('\n'),
};
const REMOVED: PrFile = {
  path: 'src/orders/legacy.ts',
  status: 'removed',
  additions: 0,
  deletions: 2,
  patch: '@@ -1,2 +0,0 @@\n-export const old = 1;\n-export const older = 2;',
};
const DOCS: PrFile = { path: 'docs/orders.md', status: 'modified', additions: 1, deletions: 0, patch: '@@ -1,1 +1,2 @@\n # Pedidos\n+# Ahora con páginas' };

const parse = (r: unknown, files = [SERVICE, REMOVED, DOCS]) => parsePresentation(JSON.stringify(r), files);
const part = (from: number, to: number, name: string, extra: Record<string, unknown> = {}) => ({ from, to, name, text: `Explica ${name}.`, ...extra });

describe('parsePresentation', () => {
  it('takes the parts that hold, in the order the skill tells the files, and measures them', () => {
    const raw = {
      summary: ['Pagina los pedidos.', 'Recorrido: el servicio, lo borrado y la doc.'],
      files: [
        {
          path: 'src/orders/service.ts',
          summary: 'El límite y las páginas.',
          parts: [
            part(7, 7, 'pages', {
              kind: 'decision',
              questions: [
                { question: '¿Por qué 4?', answer: 'Lo pidió el issue.' },
                { question: '', answer: 'sin pregunta' },
              ],
            }),
            part(4, 5, 'Los límites', { kind: 'nope' }),
          ],
        },
        { path: 'src/orders/legacy.ts', summary: 'Lo viejo.', parts: [part(1, 2, 'Lo que se va', { old: true })] },
      ],
    };

    const out = parse(raw);

    expect(out.summary).toEqual(['Pagina los pedidos.', 'Recorrido: el servicio, lo borrado y la doc.']);
    expect(out.files.map((f) => f.path)).toEqual(['src/orders/service.ts', 'src/orders/legacy.ts', 'docs/orders.md']);
    expect(out.files[0]).toEqual({
      path: 'src/orders/service.ts',
      summary: 'El límite y las páginas.',
      parts: [
        { from: 4, to: 5, name: 'Los límites', text: 'Explica Los límites.' },
        { from: 7, to: 7, name: 'pages', text: 'Explica pages.', kind: 'decision', questions: [{ question: '¿Por qué 4?', answer: 'Lo pidió el issue.' }] },
      ],
      // The old line 3 goes with what replaced it; the comment and the blank one don't count.
      uncovered: [],
      lines: 4,
      covered: 4,
    });
    expect(out.files[1]).toMatchObject({ parts: [{ from: 1, to: 2, old: true }], uncovered: [], lines: 2, covered: 2 });
    // Markdown has no comments: its heading is a line to explain.
    expect(out.files[2]).toMatchObject({ summary: '', parts: [], uncovered: [{ from: 2, to: 2 }], lines: 1, covered: 0 });
    expect(out).toMatchObject({ lines: 7, covered: 6, dropped: [] });
  });

  it('drops what can not stand, and says why', () => {
    const raw = {
      summary: 'Uno solo.',
      files: [
        { path: 'src/nope.ts', parts: [] },
        {
          path: 'src/orders/service.ts',
          parts: [
            part(3, 3, 'El comentario'),
            part(7, 9, 'Fuera del diff'),
            part(5, 7, 'MAX y pages'),
            part(7, 7, 'pages otra vez'),
            { from: 4, to: 4, name: 'Sin texto' },
            part(5, 4, 'Al revés'),
          ],
        },
        { path: 'src/orders/service.ts', parts: [] },
      ],
    };

    const out = parse(raw, [SERVICE]);

    expect(out.summary).toEqual(['Uno solo.']);
    expect(out.files[0].parts.map((p) => p.name)).toEqual(['MAX y pages']);
    expect(out.dropped).toEqual([
      'archivo "src/nope.ts": el pull request no lo cambia',
      'parte "El comentario" en src/orders/service.ts 3–3: solo resalta comentarios o líneas en blanco',
      'parte "Fuera del diff" en src/orders/service.ts 7–9: esas líneas no están juntas en el diff',
      'parte src/orders/service.ts 4–4: sin nombre o sin texto',
      'parte "Al revés" en src/orders/service.ts 5–4: líneas inválidas',
      'parte "pages otra vez" en src/orders/service.ts 7–7: se solapa con "MAX y pages"',
      'archivo "src/orders/service.ts": repetido',
    ]);
  });

  it('marks the changed code no part explains, a removed line on its old number', () => {
    const raw = { files: [{ path: 'src/orders/service.ts', parts: [] }] };

    const out = parse(raw, [SERVICE]);

    expect(out.files[0].uncovered).toEqual([
      { from: 3, to: 3, old: true },
      { from: 4, to: 5 },
      { from: 7, to: 7 },
    ]);
    expect(missingLines(out)).toBe('src/orders/service.ts: 3 (antes), 4–5, 7');
  });

  it('refuses what is not a JSON object', () => {
    const act = () => parsePresentation('[]', [SERVICE]);

    expect(act).toThrow('no es un objeto JSON');
  });
});

describe('the diff as rows', () => {
  it('numbers each line on its side and groups the changes into blocks', () => {
    const rows = rowsOf(SERVICE.patch);

    expect(rows.slice(1, 4)).toEqual([
      { t: 'eq', o: 2, n: 2, text: '', hunk: 0 },
      { t: 'del', o: 3, text: 'const LIMIT = 10;', hunk: 0, block: 0 },
      { t: 'add', n: 3, text: '// Cuántos pedidos por página.', hunk: 0, block: 0 },
    ]);
  });

  it('tells comments by the language of the file', () => {
    const cases = [
      isCommentLine('a.ts', '  // nota'),
      isCommentLine('a.ts', ' * sigue'),
      isCommentLine('compose.yml', '# nota'),
      isCommentLine('run.sh', '#!/bin/sh'),
      isCommentLine('README.md', '# Título'),
      isCommentLine('q.sql', '-- nota'),
      isCommentLine('a.ts', 'a * b'),
    ];

    expect(cases).toEqual([true, true, true, false, false, true, false]);
  });

  it('gives the agent each line with its old and new number', () => {
    const out = numberedDiff([SERVICE, { path: 'logo.png', status: 'added', additions: 0, deletions: 0 }]);

    expect(out.split('\n').slice(0, 5)).toEqual([
      '### src/orders/service.ts — modified, +5 −1',
      '@@',
      '    1     1  │import { db } from "./db";',
      '    2     2  │',
      '    3       -│const LIMIT = 10;',
    ]);
    expect(out).toContain('### logo.png — added, +0 −0\n(GitHub no muestra su diff: binario o demasiado grande)');
  });
});
