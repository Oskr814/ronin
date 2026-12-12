// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { matching } from './PrPick.js';
import { linkReady } from './model.js';

// The search of Vincular un pull request (#945).
const PRS = [
  { number: 212, title: 'Aplica el descuento por volumen', branch: 'fix/descuento-volumen', author: 'persona', draft: false },
  { number: 208, title: 'Redondea el IVA por línea', branch: 'fix/iva', author: 'persona', draft: true },
];

describe('matching', () => {
  it('finds by number, by link, or by words of its title or branch', () => {
    const by = (q: string) => matching(PRS, q).map((p) => p.number);

    expect([by(''), by('212'), by('#20'), by('https://github.com/northwind/shoppingcart/pull/208'), by('IVA'), by('volumen'), by('nada')]).toEqual([
      [212, 208],
      [212],
      [208],
      [208],
      [208],
      [212],
      [],
    ]);
  });
});

// Reemplazar and Desvincular (#956): ready once the new one and which of the issue's are picked.
describe('linkReady', () => {
  it('asks for the new one to link, both to replace, and which to unlink', () => {
    const action = (id: string) => ({ id }) as Parameters<typeof linkReady>[0];

    const ready = [
      linkReady(action('link-pr'), 214, null),
      linkReady(action('replace-pr'), 214, null),
      linkReady(action('replace-pr'), 214, 212),
      linkReady(action('unlink-pr'), null, 212),
      linkReady(action('unlink-pr'), null, null),
    ];

    expect(ready).toEqual([true, false, true, true, false]);
  });
});
