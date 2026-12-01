import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cycle, outside, unmapped } from './graph.js';

// The domain map of #825 (graph.ts): each import outside it is in
// baseline.json, which may only shrink. A new import outside the map fails;
// one that's no longer there leaves the list in the same PR.

const BASELINE = JSON.parse(readFileSync(join(import.meta.dirname, 'baseline.json'), 'utf8')) as string[];

describe('the domain map of #825', () => {
  const found = outside();

  it('has no cycles', () => {
    expect(cycle()).toEqual([]);
  });

  it('covers every file of src/domains/', () => {
    expect(unmapped(), 'Cada archivo de src/domains/ tiene destino en DESTINATION (test/graph/graph.ts).').toEqual([]);
  });

  it('gets no new import outside the map', () => {
    const added = found.filter((entry) => !BASELINE.includes(entry));

    expect(added, 'Este import queda fuera del mapa de #825 (test/graph/graph.ts, ALLOWED).').toEqual([]);
  });

  it('lists only the imports still outside the map', () => {
    const gone = BASELINE.filter((entry) => !found.includes(entry));

    expect(gone, 'Ya no están: se sacan de test/graph/baseline.json.').toEqual([]);
  });
});
