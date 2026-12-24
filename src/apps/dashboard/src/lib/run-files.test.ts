import { describe, expect, it } from 'vitest';
import { nextRead, type RunFile } from './run-files.js';

const file = (path: string, patch = '+a'): RunFile => ({ path, status: 'modified', additions: 1, deletions: 0, patch, loose: false });
const run = { runId: 'r1', taskType: 'fix-issue' };

describe('what a run going on has changed, from one read to the next (#1345)', () => {
  it('marks what changed since the last one, and remembers what the run undid', () => {
    // Arrange
    const first = nextRead(undefined, { run, version: 'a', files: [file('a.ts'), file('b.ts'), file('c.ts')] });

    // Act
    const second = nextRead(first, { run, version: 'b', files: [file('a.ts'), file('b.ts', '+b'), file('d.ts')] });

    // Assert
    expect(first.recent).toEqual([]);
    expect(second.recent).toEqual(['b.ts', 'd.ts']);
    expect(second.undone).toEqual(['c.ts']);
  });

  it('keeps its files when they are the same, and when the run ends', () => {
    // Arrange
    const first = nextRead(undefined, { run, version: 'a', commits: 1, files: [file('a.ts')] });

    // Act
    const same = nextRead(first, { run, version: 'a', commits: 1, agoMs: 2000, files: null }, 10_000);
    const ended = nextRead(same, { run: null });

    // Assert
    expect(same).toMatchObject({ files: first.files, at: 8000 });
    expect(ended).toMatchObject({ run: null, ended: run, files: first.files });
  });
});
