import { describe, expect, it } from 'vitest';
import { mappedMove, stateMapOf } from './states.js';

// Where ronin's state takes a work by the connection's mapping (#1022).

const all = () => new Set(['todo', 'doing', 'cr', 'done', 'cancel']);

describe('mappedMove', () => {
  it('stays in any status of the row without reading what it reaches', async () => {
    let read = false;

    const moved = await mappedMove({ in_progress: ['doing', 'cr'] }, 'in_progress', 'cr', () => ((read = true), all()));

    expect(moved).toEqual({ stays: true, row: 'in_progress' });
    expect(read).toBe(false);
  });

  it('moves to the first of the row it reaches, the destination first', async () => {
    const map = { in_review: ['qa', 'cr'] };

    const moved = await mappedMove(map, 'in_review', 'todo', all);

    expect(moved).toEqual({ stays: false, to: 'cr', row: 'in_review' });
  });

  it("falls back from in review to in progress's, and from discarded to done's", async () => {
    const map = { in_progress: ['doing'], in_review: [], done: ['done'] };

    const review = await mappedMove(map, 'in_review', 'doing', all);
    const discarded = await mappedMove(map, 'discarded', 'todo', all);

    expect(review).toEqual({ stays: true, row: 'in_progress' });
    expect(discarded).toEqual({ stays: false, to: 'done', row: 'done' });
  });

  it('leaves new where it is with an empty row, and has nowhere for another empty one', async () => {
    const map = { new: [], ready: [] };

    const fresh = await mappedMove(map, 'new', 'doing', all);
    const ready = await mappedMove(map, 'ready', 'doing', all);

    expect(fresh).toEqual({ stays: true, row: 'new' });
    expect(ready).toBeNull();
  });
});

describe('stateMapOf', () => {
  it("keeps ronin's states with their ids, once each, and nothing that isn't a mapping", () => {
    const raw = { done: ['a', 'a', 'b', 3, ''], nope: ['x'], ready: 'c' };

    const map = stateMapOf(raw);

    expect(map).toEqual({ done: ['a', 'b'] });
    expect(stateMapOf(null)).toBeNull();
    expect(stateMapOf(['a'])).toBeNull();
  });
});
