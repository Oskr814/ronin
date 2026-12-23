import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../git/ronin-branch.js', () => ({ remoteBranchOf: (branch: string) => branch }));
const killRunLeftovers = vi.fn((_mark: string): number[] => []);
vi.mock('./leftovers.js', () => ({ killRunLeftovers: (mark: string) => killRunLeftovers(mark) }));

const { cancelledError, leftBehind, watchCancel } = await import('./cancel.js');

const run = promisify(execFile);
const BRANCH = 'ronin/9/slice-1';

describe('watching for a cancel (#1192)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });
  afterEach(() => void vi.useRealTimers());

  it('stops the agent once someone asks, and then whatever the run left holding on', async () => {
    let by: string | null = null;
    const cancel = watchCancel('r1', '1:r1', { asked: async () => by });
    await vi.advanceTimersByTimeAsync(4_000);
    const before = cancel.signal.aborted;

    by = 'ana-dev';
    await vi.advanceTimersByTimeAsync(2_000);

    expect(before).toBe(false);
    expect(cancel.signal.aborted).toBe(true);
    expect(cancel.by()).toBe('ana-dev');
    expect(killRunLeftovers).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(6_000);
    expect(killRunLeftovers).toHaveBeenCalledExactlyOnceWith('1:r1');
  });

  it('goes on through a failure of the database, and stops looking when the run ends', async () => {
    const asked = vi.fn(async (): Promise<string | null> => null).mockRejectedValueOnce(new Error('sin base'));
    const cancel = watchCancel('r1', '1:r1', { asked });
    await vi.advanceTimersByTimeAsync(4_000);

    cancel.stop();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(asked).toHaveBeenCalledTimes(2);
    expect(cancel.signal.aborted).toBe(false);
  });
});

describe('what a cancelled run leaves (#1192)', () => {
  let root: string;
  const git = async (dir: string, ...args: string[]) =>
    (await run('git', ['-c', 'user.name=ronin', '-c', 'user.email=ronin@example.com', ...args], { cwd: dir })).stdout.trim();
  const commit = async (dir: string, file: string) => {
    await writeFile(join(dir, file), file);
    await git(dir, 'add', '.');
    await git(dir, 'commit', '-q', '-m', file);
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'ronin-cancel-'));
    await run('git', ['init', '-q', '-b', 'main', 'origin'], { cwd: root });
    await commit(join(root, 'origin'), 'inicio');
    await run('git', ['clone', '-q', 'origin', 'repo'], { cwd: root });
    await run('git', ['clone', '-q', 'origin', 'checkout'], { cwd: root });
    await git(join(root, 'checkout'), 'checkout', '-q', '-b', BRANCH);
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it('counts the commits ronin never got and the files with changes, not what it staged', async () => {
    // Arrange: one commit handed to ronin, which staged it; two more, and a file, that weren't.
    const [checkout, repo] = [join(root, 'checkout'), join(root, 'repo')];
    await commit(checkout, 'uno');
    await git(repo, 'fetch', '-q', checkout, `${BRANCH}:refs/ronin/staged/${BRANCH}`);
    await commit(checkout, 'dos');
    await commit(checkout, 'tres');
    await writeFile(join(checkout, 'cuatro'), 'a medias');

    // Act
    const left = await leftBehind(checkout, repo, BRANCH, null);

    // Assert
    expect(left).toEqual({ commits: 2, files: 1 });
  });

  it('is nothing to tell where there is no repository', async () => {
    expect(await leftBehind(root, root, BRANCH, null)).toBeNull();
  });

  it.each([
    [{ commits: 2, files: 1 }, 'La canceló ana-dev. Quedó sin subir: 2 commits y 1 archivo con cambios.'],
    [{ commits: 1, files: 0 }, 'La canceló ana-dev. Quedó sin subir: 1 commit.'],
    [{ commits: 0, files: 0 }, 'La canceló ana-dev. No quedó nada sin subir.'],
    [null, 'La canceló ana-dev.'],
  ])('is said in words: %o', (left, text) => {
    expect(cancelledError('ana-dev', left).message).toBe(text);
  });
});
