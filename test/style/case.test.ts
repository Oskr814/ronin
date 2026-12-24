import { readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Two modules of a folder whose names differ only in case (`Diff.tsx` and
// `diff.ts`) are one and the same import on macOS, whose disk doesn't tell
// them apart: the typecheck, the lint and the build fail there, and pass in
// the CI's Linux.

const ROOT = resolve(import.meta.dirname, '..', '..');
const moduleName = (name: string) => name.replace(/\.(tsx?|jsx?|mjs|cjs)$/, '');

// The names of one folder that are the same but for their case.
export function sameButCase(names: string[]): string[][] {
  const byName = new Map<string, string[]>();
  for (const name of names) {
    const key = moduleName(name).toLowerCase();
    byName.set(key, [...(byName.get(key) ?? []), name]);
  }

  return [...byName.values()].filter((same) => new Set(same.map(moduleName)).size > 1);
}

function clashes(dir: string): string[] {
  const entries = readdirSync(dir, { withFileTypes: true }).filter((e) => e.name !== 'node_modules');
  const here = sameButCase(entries.map((e) => e.name)).map((same) => `${relative(ROOT, dir)}: ${same.join(', ')}`);

  return [...here, ...entries.filter((e) => e.isDirectory()).flatMap((e) => clashes(join(dir, e.name)))];
}

describe('the names of the files', () => {
  it('tells apart those that differ only in case, whatever their extension', () => {
    expect(sameButCase(['Diff.tsx', 'diff.ts', 'model.ts'])).toEqual([['Diff.tsx', 'diff.ts']]);
    expect(sameButCase(['syntax.ts', 'syntax', 'Files.tsx', 'Files.test.tsx'])).toEqual([]);
  });

  it('never differ only in case within a folder', () => {
    const found = ['src', 'test', 'scripts'].flatMap((dir) => clashes(join(ROOT, dir)));

    expect(found, 'En macOS estos archivos son el mismo import: uno necesita otro nombre.').toEqual([]);
  });
});
