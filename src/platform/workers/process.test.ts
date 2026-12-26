import { describe, expect, it } from 'vitest';
import { pidAlive, processMark, sameProcess, signature, signerAlive } from './process.js';

describe('pidAlive', () => {
  it('is true for a running process, and false for one that is not', () => {
    expect(pidAlive(process.pid)).toBe(true);
    expect(pidAlive(2 ** 22 + 12345)).toBe(false);
  });

  it('is false for what is not a pid', () => {
    for (const pid of [undefined, null, 'x', 0, -1, 1.5, NaN]) expect(pidAlive(pid)).toBe(false);
  });
});

// Only Linux says who a process is.
describe.skipIf(processMark(process.pid) === null)('who a process is', () => {
  const mine = processMark(process.pid);
  // `?.`: where it's skipped, this still runs.
  // The same pid, from before the machine started again.
  const before = `otro-arranque:${mine?.split(':')[1]}`;

  it('tells a process from another with its pid', () => {
    expect(sameProcess(process.pid, mine)).toBe(true);
    expect(sameProcess(process.pid, before)).toBe(false);
    expect(sameProcess(process.pid, null)).toBe(false);
    expect(sameProcess(2 ** 22 + 12345, mine)).toBe(false);
    expect(sameProcess(null, null)).toBe(false);
  });

  it('tells whether who signed a lock is still there, also one with the pid alone', () => {
    expect(signerAlive(signature())).toBe(true);
    expect(signerAlive(`${process.pid} ${before}`)).toBe(false);
    expect(signerAlive(`${process.pid}\n`)).toBe(true);
    expect(signerAlive('')).toBe(false);
  });
});
