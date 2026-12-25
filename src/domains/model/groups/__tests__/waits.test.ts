import { describe, expect, it } from 'vitest';
import type { Wait } from '../types.js';
import { withoutCycles } from '../waits.js';

const wait = (issue: string, needs: string, source: Wait['source'] = 'read'): Wait => ({ issue, needs, needsKey: needs, why: 'x', source });
const pairs = (waits: Wait[]) => waits.map((w) => `${w.issue}>${w.needs}`);

// What can hold together, so no issue waits forever (#1146).
describe('withoutCycles', () => {
  it('keeps a chain and what two of them need from the same one', () => {
    const waits = [wait('b', 'a'), wait('c', 'b'), wait('d', 'a'), wait('d', 'c')];

    expect(pairs(withoutCycles(waits))).toEqual(['b>a', 'c>b', 'd>a', 'd>c']);
  });

  it('leaves out what closes a circle, an issue with itself and one said twice: the first said stands', () => {
    const waits = [wait('a', 'b', 'person'), wait('b', 'c'), wait('c', 'a'), wait('a', 'a'), wait('a', 'b')];

    expect(withoutCycles(waits)).toEqual([waits[0], waits[1]]);
  });

  it('counts what the other groups wait for', () => {
    expect(withoutCycles([wait('b', 'a')], [{ issue: 'a', needs: 'b' }])).toEqual([]);
  });
});
