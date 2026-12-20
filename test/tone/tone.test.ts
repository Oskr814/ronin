import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { countsOf, scanFile, scanTone, type Finding } from './tone.js';

// The tone of what ronin writes (#611, AGENTS.md «El tono»): what was there
// before the rule is in baseline.json, and goes as each part is rewritten.
// A file with more than its baseline fails; one with less, too, so the
// baseline only goes down (`pnpm tone --update`).

const ROOT = resolve(import.meta.dirname, '..', '..');
const BASELINE = JSON.parse(readFileSync(resolve(import.meta.dirname, 'baseline.json'), 'utf8')) as Record<string, number>;

// It reads the whole repository: some 3 s alone, and more with the rest of the suite.
const SCAN_MS = 30_000;

describe('the tone', () => {
  it('adds nothing to what was there before the rule, and the baseline keeps up with what goes', { timeout: SCAN_MS }, () => {
    const found = scanTone(ROOT);
    const counts = countsOf(found);

    const over = Object.entries(counts).filter(([file, n]) => n > (BASELINE[file] ?? 0));
    const shown = over.flatMap(([file]) => found.filter((f) => f.file === file).map((f) => `${f.file}:${f.line} ${f.kind}: ${f.word}`));
    expect(shown, 'Con voseo, abreviaturas o «pull request» a mano (AGENTS.md, «El tono»). `pnpm tone <archivo>` los muestra.').toEqual([]);
    const under = Object.keys(BASELINE).filter((file) => (counts[file] ?? 0) < BASELINE[file]);
    expect(under, 'Quedan menos que en test/tone/baseline.json: bájala con `pnpm tone --update`.').toEqual([]);
  });
});

describe('what the check finds', () => {
  // What it finds in a file written for the test, under a temporary root.
  const scan = (file: string, text: string): Array<Pick<Finding, 'kind' | 'word'>> => {
    const root = mkdtempSync(join(tmpdir(), 'ronin-tone-'));
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
    return scanFile(root, file).map(({ kind, word }) => ({ kind, word }));
  };

  it('finds the voseo, and not the «tú» nor the words that end like it', () => {
    const found = scan(
      'src/apps/dashboard/src/x.tsx',
      `const a = 'Probá de nuevo: podés elegir el repositorio acá.'; const b = 'Prueba de nuevo: está más claro después.';`,
    );

    expect(found).toEqual([
      { kind: 'voseo', word: 'Probá' },
      { kind: 'voseo', word: 'podés' },
      { kind: 'voseo', word: 'acá' },
    ]);
  });

  it('lets ronin talk in the first person where it writes as itself, and not in the dashboard', () => {
    const text = `const a = 'Abrí el PR con lo que pediste y escribí el resumen en el issue.';`;

    expect(scan('src/domains/x/comment.ts', text).map((f) => f.word)).toEqual(['PR']);
    expect(scan('src/apps/dashboard/src/y.tsx', text).map((f) => f.word)).toEqual(['Abrí', 'PR', 'escribí']);
  });

  it('leaves out a string marked as written for an agent', () => {
    const found = scan(
      'src/domains/x/run.ts',
      ['// tone: keep, an answer to the agent.', "throw new Error('no hay una app levantada en el repo');"].join('\n'),
    );

    expect(found).toEqual([]);
  });

  it('finds the abbreviations in prose, not in code, file names, flags or English', () => {
    const found = scan(
      'src/domains/x/messages.ts',
      [
        "const a = 'No se pudo leer el repo ni la app del PR.';",
        "const b = 'Falta el archivo `repos.json` en el repositorio: corre --repo con ronin.app.json';",
        "const c = 'repo';",
        "const d = 'the repo has no app';",
        'const e = `Se bajó la app ${app} del repositorio`;',
      ].join('\n'),
    );

    expect(found).toEqual([
      { kind: 'abreviatura', word: 'repo' },
      { kind: 'abreviatura', word: 'app' },
      { kind: 'abreviatura', word: 'PR' },
      { kind: 'abreviatura', word: 'app' },
    ]);
  });

  it('finds «slice» in what a person reads, not in code or a branch (#1208)', () => {
    // Act
    const found = scan(
      'src/apps/dashboard/src/x.tsx',
      [
        "const a = 'Abrir la slice 2';",
        'const b = <h3>Slices</h3>;',
        "const c = 'implement-slice';",
        "const d = 'la rama `ronin/12/slice-1` de la parte 1';",
      ].join('\n'),
    );

    // Assert
    expect(found).toEqual([
      { kind: 'slice', word: 'slice' },
      { kind: 'slice', word: 'Slices' },
    ]);
  });

  it('finds a short label of the dashboard, without a common word, and not a class name', () => {
    const found = scan(
      'src/apps/dashboard/src/x.tsx',
      ["const a = { 'present-pr': 'Presentar PR' };", 'const b = <div className={`app ${open ? "menu" : ""}`}>Las app abiertas</div>;'].join('\n'),
    );

    expect(found).toEqual([
      { kind: 'abreviatura', word: 'PR' },
      { kind: 'abreviatura', word: 'app' },
    ]);
  });

  it("finds a single word between the dashboard's tags, and not a key without a space (#959)", () => {
    const found = scan(
      'src/apps/dashboard/src/x.tsx',
      ['const a = <th>PRs</th>;', 'const b = <option value="">Repos</option>;', "const c = open('repos');", 'const d = <th>Repositorios</th>;'].join('\n'),
    );

    expect(found).toEqual([
      { kind: 'abreviatura', word: 'PRs' },
      { kind: 'abreviatura', word: 'Repos' },
    ]);
  });

  it('finds «pull request» written by hand only in the dashboard and the portal, which take it from the integration', () => {
    const text = `const a = <p>Se abre el pull request con el cambio.</p>;`;

    expect(scan('src/apps/portal/src/z.tsx', text)).toEqual([{ kind: 'pull request', word: 'pull request' }]);
    expect(scan('src/domains/x/z.tsx', text)).toEqual([]);
  });

  it('reads what a shell script prints, not its comments or its variables', () => {
    const found = scan(
      'scripts/x.sh',
      [
        '# Abrí el repo: a comment.',
        'echo "Abrí el tablero y elegí el repo."',
        'echo "ronin: creé $ENV_FILE en el repositorio."',
        "cat <<'EOF'",
        'Para levantar la app:',
        '  docker compose up -d',
        'EOF',
        '# tone: keep, what not to write.',
        'echo "no se escribe acá"',
      ].join('\n'),
    );

    expect(found).toEqual([
      { kind: 'voseo', word: 'Abrí' },
      { kind: 'voseo', word: 'elegí' },
      { kind: 'abreviatura', word: 'repo' },
      { kind: 'abreviatura', word: 'app' },
    ]);
  });

  it("reads a site page's prose, not its code blocks, its links or its imports", () => {
    const found = scan(
      'docs/site/src/content/docs/x.mdx',
      [
        '---',
        'title: "El repo"',
        '---',
        "import { Aside } from '@astrojs/starlight/components';",
        'Elegí el [repositorio](/ronin/repos/) y abrí el PR.',
        '<!-- tone: keep, quoted as what not to write. -->',
        'Se dice «aquí», no «acá».',
        '```sh',
        'pnpm app repo',
        '```',
      ].join('\n'),
    );

    expect(found).toEqual([
      { kind: 'abreviatura', word: 'repo' },
      { kind: 'voseo', word: 'Elegí' },
      { kind: 'voseo', word: 'abrí' },
      { kind: 'abreviatura', word: 'PR' },
    ]);
  });
});
