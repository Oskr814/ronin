import { describe, expect, it } from 'vitest';
import type { AsksRead } from '@domains/review/asks/store.js';
import { computeMisses } from '../misses.js';

const ask = (pr: number, kind: AsksRead['asks'][number]['kind'], title = '') => ({ repo: 'acme/tienda', pr, kind, title });

describe('computeMisses (#1341)', () => {
  it('counts the problems apart from the rest, and neither what the review said nor what repeats', () => {
    const asks = [ask(1, 'code', 'Falla'), ask(1, 'screen', 'Se corta'), ask(2, 'known'), ask(2, 'repeat'), ask(3, 'other'), ask(4, 'code', 'Falta')];

    const view = computeMisses({ started: true, prs: 9, asks });

    expect(view).toEqual({ started: true, prs: 9, withMisses: 2, code: 2, screen: 1, others: 1, list: [asks[0], asks[1], asks[5]] });
  });

  it('lists only the latest ones, but counts them all', () => {
    const asks = Array.from({ length: 25 }, (_, i) => ask(i + 1, 'code', `Problema ${i + 1}`));

    const view = computeMisses({ started: true, prs: 25, asks });

    expect(view.code).toBe(25);
    expect(view.list).toHaveLength(20);
  });
});
