import { describe, expect, it } from 'vitest';
import type { WorkState } from '@platform/db/schema.js';
import { canMoveChange, canMoveTask, canMoveWork, isClosedWork } from '../states.js';

// The state machines of §3, without a database.

describe('work states', () => {
  it('follows new → ready → in_progress → in_review → done', () => {
    const path: WorkState[] = ['new', 'ready', 'in_progress', 'in_review', 'done'];

    const moves = path.slice(1).map((to, i) => canMoveWork(path[i]!, to));

    expect(moves).toEqual([true, true, true, true]);
  });

  it('can be discarded from any state but done and discarded', () => {
    const from: WorkState[] = ['new', 'ready', 'in_progress', 'in_review', 'done', 'discarded'];

    const discardable = from.filter((state) => canMoveWork(state, 'discarded'));

    expect(discardable).toEqual(['new', 'ready', 'in_progress', 'in_review']);
  });

  it('goes from new straight to done when the team did it without ronin', () => {
    expect(canMoveWork('new', 'done')).toBe(true);
    expect(canMoveWork('ready', 'done')).toBe(false);
  });

  it('goes back from in_review to in_progress, but never back to new or ready', () => {
    expect(canMoveWork('in_review', 'in_progress')).toBe(true);
    expect(canMoveWork('in_progress', 'ready')).toBe(false);
    expect(canMoveWork('ready', 'new')).toBe(false);
  });

  it('done and discarded close the work, and only taking it up again moves it (moveWork, #1423)', () => {
    expect(canMoveWork('done', 'in_progress')).toBe(true);
    expect(canMoveWork('done', 'in_review')).toBe(false);
    expect(canMoveWork('discarded', 'new')).toBe(false);
    expect(isClosedWork('done')).toBe(true);
    expect(isClosedWork('discarded')).toBe(true);
    expect(isClosedWork('in_review')).toBe(false);
  });
});

describe('task and change states', () => {
  it('a task goes back to pending when its run gives up, and merged is final', () => {
    expect(canMoveTask('in_progress', 'pending')).toBe(true);
    expect(canMoveTask('pending', 'in_review')).toBe(true);
    expect(canMoveTask('merged', 'in_review')).toBe(false);
  });

  it('a closed change can be reopened; a merged one cannot', () => {
    expect(canMoveChange('closed', 'open')).toBe(true);
    expect(canMoveChange('merged', 'open')).toBe(false);
  });
});
