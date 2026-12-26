import { describe, expect, it } from 'vitest';
import { RateLimit, takeAttempt, undoAttempt, type Attempt } from '../rate-limit.js';

describe('RateLimit', () => {
  it('blocks past the maximum until the window goes by', () => {
    const limit = new RateLimit(2, 1000);

    limit.hit('a', 0);
    limit.hit('a', 500);

    expect(limit.blocked('a', 900)).toBe(true);
    expect(limit.blocked('b', 900)).toBe(false);
    expect(limit.blocked('a', 1100)).toBe(false);
  });

  it('keeps so many keys, and lets go of the one without attempts for the longest', () => {
    const limit = new RateLimit(1, 1000, 2);

    limit.hit('a', 0);
    limit.hit('b', 1);
    limit.hit('a', 2);
    limit.hit('c', 3);

    expect(limit.size).toBe(2);
    expect(['a', 'b', 'c'].map((key) => limit.blocked(key, 4))).toEqual([true, false, true]);
  });

  it('counts an attempt in every limit or in none, and takes it back', () => {
    const [byEmail, byIp] = [new RateLimit(1, 1000), new RateLimit(2, 1000)];
    const attempt: Attempt = [
      [byEmail, 'a'],
      [byIp, 'ip'],
    ];

    expect(takeAttempt(attempt)).toBe(true);
    expect(takeAttempt(attempt)).toBe(false);
    byIp.hit('ip');
    expect(byIp.blocked('ip')).toBe(true);

    undoAttempt(attempt);

    expect(byEmail.blocked('a')).toBe(false);
    expect(byIp.blocked('ip')).toBe(false);
  });
});
