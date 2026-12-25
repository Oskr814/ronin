import { describe, expect, it } from 'vitest';
import { foldersOf } from './repo-files.js';

describe('foldersOf (#1146)', () => {
  it('puts the paths in their folders, by name', () => {
    const root = foldersOf(['src/b.ts', 'README.md', 'src/a.ts', 'docs/uso.md']);

    expect(root.files).toEqual(['README.md']);
    expect(root.folders.map((f) => [f.name, f.files])).toEqual([
      ['docs', ['docs/uso.md']],
      ['src', ['src/a.ts', 'src/b.ts']],
    ]);
  });

  it('joins a folder that only has another one inside', () => {
    const root = foldersOf(['src/apps/api/a.ts', 'src/apps/web/b.ts']);

    const [src] = root.folders;
    expect(src).toMatchObject({ name: 'src/apps', path: 'src/apps', files: [] });
    expect(src!.folders.map((f) => f.path)).toEqual(['src/apps/api', 'src/apps/web']);
  });
});
