import { describe, expect, it } from 'vitest';
import { cycle, outside, unmapped } from './graph.js';

// The domain map of #825 (graph.ts): no import goes outside it.

describe('the domain map of #825', () => {
  it('has no cycles', () => {
    expect(cycle()).toEqual([]);
  });

  it('covers every file of src/domains/', () => {
    expect(unmapped(), 'Cada archivo de src/domains/ tiene destino en DESTINATION (test/graph/graph.ts).').toEqual([]);
  });

  it('has no import outside the map', () => {
    expect(outside(), 'Este import queda fuera del mapa de #825 (test/graph/graph.ts, ALLOWED).').toEqual([]);
  });
});
