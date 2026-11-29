import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The size of a file of src/ (#798): a .tsx up to 400 lines and a .ts up to
// 500. What grows is split into a folder of the same name, never made
// longer (docs/ARCHITECTURE.md, «Estructura del código»). The files that
// were over before the rule are in size-baseline.json, each with its lines
// then: none may grow, and each leaves the list once it's split.
//
// Left out: the tests and their helpers, vendor/, the migrations (never
// edited once merged) and what's declarative, marked with `// size: keep`
// and why in its first lines (the tables' types, a list of data).

const ROOT = resolve(import.meta.dirname, '..', '..');
const SRC = join(ROOT, 'src');
const BASELINE = JSON.parse(readFileSync(join(import.meta.dirname, 'size-baseline.json'), 'utf8')) as Record<string, number>;

export const LIMITS = { tsx: 400, ts: 500 } as const;
const KEEP = /^\s*\/\/ size: keep\b/m;
const OUT = /(^|\/)(node_modules|vendor|migrations|dist)\//;
const TEST = /\.test\.tsx?$|(^|\/)test-[^/]+\.tsx?$/;

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path);

    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

// Each file over its limit, with its lines.
export function oversized(root = ROOT): Record<string, number> {
  const over: Record<string, number> = {};
  for (const path of files(join(root, 'src'))) {
    const file = relative(root, path);
    if (OUT.test(file) || TEST.test(file)) continue;
    const text = readFileSync(path, 'utf8');
    if (KEEP.test(text.split('\n').slice(0, 15).join('\n'))) continue;
    const lines = text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
    if (lines > LIMITS[file.endsWith('.tsx') ? 'tsx' : 'ts']) over[file] = lines;
  }

  return over;
}

describe('the size of a file', () => {
  const over = oversized();

  it('is within its limit, or no more than it was before the rule', () => {
    const grew = Object.entries(over)
      .filter(([file, lines]) => lines > (BASELINE[file] ?? 0))
      .map(
        ([file, lines]) =>
          `${file}: ${lines} líneas (${BASELINE[file] ? `eran ${BASELINE[file]}` : `el límite es ${LIMITS[file.endsWith('.tsx') ? 'tsx' : 'ts']}`})`,
      );

    expect(grew, 'Un archivo que crece se parte en una carpeta con su nombre (docs/ARCHITECTURE.md, «Estructura del código»).').toEqual([]);
  });

  it('leaves the baseline once it is split', () => {
    const split = Object.keys(BASELINE).filter((file) => !(file in over));

    expect(split, 'Ya están dentro del límite: sácalos de test/style/size-baseline.json.').toEqual([]);
  });

  it('counts what it says it counts', () => {
    expect(SRC.startsWith(ROOT)).toBe(true);
    expect(Object.keys(over).every((file) => file.startsWith('src/') && !TEST.test(file) && !OUT.test(file))).toBe(true);
  });
});
