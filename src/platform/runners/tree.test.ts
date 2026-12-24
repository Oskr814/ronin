import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyTree, packTree } from './tree.js';

let root: string;
let there: string;
let here: string;
let start: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=ana', '-c', 'user.email=ana@example.com', ...args], { cwd, encoding: 'utf8' }).trimEnd();

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ronin-tree-test-'));
  [there, here] = [join(root, 'there'), join(root, 'here')];
  git(root, 'init', '-q', '-b', 'main', there);
  await writeFile(join(there, '.gitignore'), 'node_modules\n');
  await writeFile(join(there, 'app.txt'), 'uno');
  await writeFile(join(there, 'viejo.txt'), 'viejo');
  git(there, 'add', '.');
  git(there, 'commit', '-q', '-m', 'uno');
  start = git(there, 'rev-parse', 'HEAD');
  git(root, 'clone', '-q', there, here);
});
afterEach(async () => rm(root, { recursive: true, force: true }));

describe("a run's checkout, in the central node", () => {
  it('has the same commits, the same branch and the same uncommitted changes', async () => {
    git(there, 'checkout', '-q', '-b', 'feat/x');
    await writeFile(join(there, 'app.txt'), 'dos');
    git(there, 'commit', '-qam', 'dos');
    await writeFile(join(there, 'app.txt'), 'tres');
    await writeFile(join(there, 'agregado.txt'), 'a');
    git(there, 'add', 'agregado.txt');
    await writeFile(join(there, 'suelto con ñ.txt'), 's');
    await rm(join(there, 'viejo.txt'));
    await writeFile(join(there, 'node_modules'), 'ignorado');
    const state = git(there, 'status', '--porcelain');

    await applyTree(here, await packTree(there, start, null), null);

    expect(git(here, 'status', '--porcelain')).toBe(state);
    expect(git(here, 'rev-parse', 'HEAD', '--abbrev-ref', 'HEAD')).toBe(git(there, 'rev-parse', 'HEAD', '--abbrev-ref', 'HEAD'));
    expect(await readFile(join(here, 'app.txt'), 'utf8')).toBe('tres');
    expect(git(there, 'status', '--porcelain')).toBe(state);
  });

  it('follows each new state, also back to nothing changed', async () => {
    await writeFile(join(there, 'app.txt'), 'dos');
    await writeFile(join(there, 'nuevo.txt'), 'n');
    await applyTree(here, await packTree(there, start, null), null);
    git(there, 'checkout', '-q', 'app.txt');
    await rm(join(there, 'nuevo.txt'));

    await applyTree(here, await packTree(there, start, null), null);

    expect(git(here, 'status', '--porcelain')).toBe('');
    expect(git(here, 'rev-parse', 'HEAD')).toBe(start);
  });

  it('goes back to where the run started, with what was uncommitted', async () => {
    await writeFile(join(there, 'antes.txt'), 'a');
    const before = await packTree(there, start, null);
    await writeFile(join(there, 'nuevo.txt'), 'n');
    git(there, 'add', '.');
    git(there, 'commit', '-qm', 'dos');
    await applyTree(here, await packTree(there, start, null), null);

    await applyTree(here, before, null);

    expect(git(here, 'rev-parse', 'HEAD')).toBe(start);
    expect(git(here, 'status', '--porcelain')).toBe('?? antes.txt');
  });

  it('takes neither a commit that is not the one it says nor a branch that is an option', async () => {
    const tree = await packTree(there, start, null);

    await expect(applyTree(here, { ...tree, head: 'a'.repeat(40) }, null)).rejects.toThrow('no corresponde');
    await expect(applyTree(here, { ...tree, branch: '--orphan' }, null)).rejects.toThrow();
  });
});
