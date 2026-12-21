import { describe, expect, it } from 'vitest';
import { commitsAfter } from '../follow-up.js';

describe('the commits after the last analysis', () => {
  it('counts the ones after its head, and none if its head is gone', () => {
    const commits = [{ sha: 'aaa' }, { sha: 'bbb' }, { sha: 'ccc' }];

    const counted = [commitsAfter(commits, 'aaa'), commitsAfter(commits, 'ccc'), commitsAfter(commits, 'zzz')];

    expect(counted).toEqual([2, 0, null]);
  });
});
