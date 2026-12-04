import { describe, expect, it } from 'vitest';
import { byFolder, inFolderOrder } from './folders.js';

// A subfolder's file between two of its parent's (as the PR lists them): the
// tree groups by folder, and the diffs have to go in that same order.
const files = [{ path: 'README.md' }, { path: 'src/a.ts' }, { path: 'src/sub/b.ts' }, { path: 'src/z.ts' }, { path: 'docs/c.md' }];

describe('byFolder', () => {
  it('groups by folder, each where its first file is', () => {
    const groups = byFolder(files);

    expect(groups.map(([dir, list]) => [dir, list.map((f) => f.path)])).toEqual([
      ['', ['README.md']],
      ['src', ['src/a.ts', 'src/z.ts']],
      ['src/sub', ['src/sub/b.ts']],
      ['docs', ['docs/c.md']],
    ]);
  });

  it('gives the diffs the order of the tree', () => {
    const order = inFolderOrder(files).map((f) => f.path);

    expect(order).toEqual(['README.md', 'src/a.ts', 'src/z.ts', 'src/sub/b.ts', 'docs/c.md']);
  });
});
