// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { finding } from './test-findings.js';
import { byFile, inDiffOrder, pendingByFile } from './model.js';
import { positionOf, stepFinding } from './step.js';
import type { PrFile } from '../diff.js';

// n and p in Archivos (#1149, part 2), and the counts of the tree, on invented findings.

const file = (path: string): PrFile => ({ path, status: 'modified', additions: 1, deletions: 0, patch: '' });
const FILES = [file('src/cart/coupon.ts'), file('src/cart/total.ts')];
const a = finding({ id: 'a', path: 'src/cart/total.ts', lineFrom: 2, kind: 'shortcut' });
const b = finding({ id: 'b', path: 'src/cart/coupon.ts', lineFrom: 9, kind: 'risk' });
const c = finding({ id: 'c', path: 'src/cart/coupon.ts', lineFrom: 3, status: 'resolved' });
const d = finding({ id: 'd', path: 'src/cart/total.ts', lineFrom: 8, status: 'stale' });
const ok = finding({ id: 'ok', path: 'src/cart/coupon.ts', lineFrom: 1, kind: 'covered' });

describe('the order of the findings', () => {
  it('is the files as shown, then the line, without the «covered» marks', () => {
    // Act
    const order = inDiffOrder([a, b, c, d, ok], FILES).map((f) => f.id);

    // Assert
    expect(order).toEqual(['c', 'b', 'a', 'd']);
  });
});

describe('n and p', () => {
  const order = inDiffOrder([a, b, c, d, ok], FILES);

  it('go to the next one still to resolve, skipping the resolved ones', () => {
    // Act
    const next = stepFinding(order, 'c', 1, 0);
    const back = stepFinding(order, 'a', -1, 0);

    // Assert
    expect(next).toEqual({ id: 'b' });
    expect(back).toEqual({ id: 'b' });
  });

  it('go round, and say so', () => {
    // Act
    const next = stepFinding(order, 'd', 1, 0);
    const back = stepFinding(order, 'b', -1, 0);

    // Assert
    expect(next).toEqual({ id: 'b', note: 'De vuelta al primero sin resolver.' });
    expect(back).toEqual({ id: 'd', note: 'De vuelta al último sin resolver.' });
  });

  it('without a current one, start from where the list is scrolled', () => {
    // Act
    const next = stepFinding(order, null, 1, 2);
    const back = stepFinding(order, null, -1, 2);
    const pastAll = stepFinding(order, null, 1, -1);

    // Assert
    expect(next).toEqual({ id: 'a' });
    expect(back).toEqual({ id: 'b' });
    expect(pastAll).toEqual({ id: 'b' });
  });

  it('say when there is none, or none left', () => {
    // Act
    const none = stepFinding([], null, 1, 0);
    const left = stepFinding(inDiffOrder([c], FILES), 'c', 1, 0);
    const only = stepFinding(inDiffOrder([b, c], FILES), 'b', 1, 0);

    // Assert
    expect(none).toEqual({ note: 'No hay hallazgos.' });
    expect(left).toEqual({ note: 'No quedan hallazgos sin resolver.' });
    expect(only).toEqual({ id: 'b', note: 'Es el único sin resolver.' });
  });

  it('count its place among all the findings', () => {
    // Act
    const at = positionOf(order, 'a');

    // Assert
    expect(at).toBe('3/4');
  });
});

describe('the counts of the tree', () => {
  it('count by file the open and stale ones, with the gravest kind', () => {
    // Act
    const counts = pendingByFile(byFile([a, b, c, d, ok]));

    // Assert
    expect([...counts]).toEqual([
      ['src/cart/total.ts', { n: 2, kind: 'bug' }],
      ['src/cart/coupon.ts', { n: 1, kind: 'risk' }],
    ]);
  });
});
