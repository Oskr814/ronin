import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { changesReader, showsOf, type RunCheckoutAt } from './run-changes.js';

// What a run going on has changed (#1345), on a real git: a GitHub of its
// own, the shared clone and the run's checkout, a worktree of it.
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'run-changes-'));
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const origin = join(root, 'origin.git');
  const repo = join(root, 'repo');
  const dir = join(root, 'run');
  git(root, 'init', '--quiet', '--bare', '-b', 'main', origin);
  git(root, 'clone', '--quiet', origin, repo);
  git(repo, 'config', 'user.name', 'ronin');
  git(repo, 'config', 'user.email', 'ronin@example.test');
  writeFileSync(join(repo, 'total.ts'), 'uno\ndos\n');
  writeFileSync(join(repo, 'old.ts'), 'viejo\n');
  writeFileSync(join(repo, '.gitignore'), '.env\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '--quiet', '-m', 'Carrito');
  git(repo, 'push', '--quiet', 'origin', 'HEAD:main');
  git(repo, 'worktree', 'add', '--quiet', '-b', 'ronin/12/descuento', dir, 'origin/main');
  const write = (name: string, text: string) => writeFileSync(join(dir, name), text);
  const commit = (message: string) => {
    git(dir, 'add', '-A');
    git(dir, 'commit', '--quiet', '-m', message);
  };
  const at = (shows: RunCheckoutAt['shows'] = 'all'): RunCheckoutAt => ({ dir, repoPath: repo, branch: 'ronin/12/descuento', user: null, shows });

  return { git, repo, dir, write, commit, at };
}

const brief = (files: Array<{ path: string; status: string; loose: boolean }> | undefined) => files?.map((f) => [f.path, f.status, f.loose]);

describe('what a run going on has changed', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
  });

  it('shows its commits and what it has without one, and never what git ignores', async () => {
    // Arrange
    t.write('discount.ts', 'nuevo\n');
    t.commit('Descuento');
    t.write('total.ts', 'uno\ntres\n');
    rmSync(join(t.dir, 'old.ts'));
    t.write('.env', 'SECRET=1\n');

    // Act
    const changes = await changesReader(t.at()).look();

    // Assert
    expect(changes?.commits).toBe(1);
    expect(brief(changes?.files)).toEqual([
      ['discount.ts', 'added', false],
      ['old.ts', 'removed', true],
      ['total.ts', 'modified', true],
    ]);
    expect(changes?.files[2].patch).toContain('-dos\n+tres');
  });

  it('says nothing new while nothing changes, and leaves the index of the agent as it was', async () => {
    // Arrange
    const reader = changesReader(t.at());
    t.write('discount.ts', 'nuevo\n');

    // Act
    const first = await reader.look();
    const second = await reader.look();
    t.write('discount.ts', 'nuevo\notro\n');
    const third = await reader.look();
    rmSync(join(t.dir, 'discount.ts'));
    const undone = await reader.look();

    // Assert
    expect(first?.files).toHaveLength(1);
    expect(second).toBeNull();
    expect(third?.files[0].additions).toBe(2);
    expect(undone?.files).toEqual([]);
    expect(t.git(t.dir, 'diff', '--cached', '--name-only')).toBe('');
  });

  it("counts from what its pull request has, and what it pushes stops being the run's", async () => {
    // Arrange
    t.write('discount.ts', 'nuevo\n');
    t.commit('Descuento');
    t.git(t.dir, 'push', '--quiet', 'origin', 'HEAD');
    const reader = changesReader(t.at());

    // Act
    const start = await reader.look();
    t.write('total.ts', 'uno\n');
    t.commit('Total');
    const committed = await reader.look();
    t.git(t.dir, 'push', '--quiet', 'origin', 'HEAD');
    const pushed = await reader.look();

    // Assert
    expect(start?.files).toEqual([]);
    expect(brief(committed?.files)).toEqual([['total.ts', 'modified', false]]);
    expect(pushed).toMatchObject({ commits: 0, files: [] });
  });

  it('keeps showing a branch pushed for the first time, until its pull request opens', async () => {
    // Arrange
    const reader = changesReader(t.at());
    t.write('discount.ts', 'nuevo\n');
    t.commit('Descuento');
    await reader.look();

    // Act
    t.git(t.dir, 'push', '--quiet', 'origin', 'HEAD');
    t.write('total.ts', 'uno\n');
    const after = await reader.look();

    // Assert
    expect(after?.files.map((f) => f.path)).toEqual(['discount.ts', 'total.ts']);
  });

  it('shows only the commits in a review, whose checkout ronin leaves without the files of the agent', async () => {
    // Arrange
    t.write('discount.ts', 'nuevo\n');
    t.commit('Descuento');
    rmSync(join(t.dir, 'old.ts'));

    // Act
    const changes = await changesReader(t.at('commits')).look();

    // Assert
    expect(brief(changes?.files)).toEqual([['discount.ts', 'added', false]]);
  });

  it('leaves nothing of its own in the checkout', async () => {
    // Arrange
    const reader = changesReader(t.at());
    const gitDir = t.git(t.dir, 'rev-parse', '--absolute-git-dir');
    await reader.look();
    const during = existsSync(join(gitDir, 'ronin-run-index'));

    // Act
    await reader.close();

    // Assert
    expect(during).toBe(true);
    expect(readdirSync(gitDir).filter((f) => f.startsWith('ronin-run-index'))).toEqual([]);
  });
});

describe('which runs show what they change', () => {
  const actions = (...allowed: string[]) => ({ allowed }) as never;

  it('the ones that may push, and the review of what is not published yet', () => {
    // Act
    const writes = showsOf({ actions: actions('git.push'), checkout: { kind: 'branch' } });
    const reviews = showsOf({ checkout: { kind: 'untrusted-pr-head', prNumber: 0, sha: 'a', staged: true } });
    const others = showsOf({ checkout: { kind: 'untrusted-pr-head', prNumber: 7, sha: 'a' } });
    const plans = showsOf({ actions: actions('tasks.set'), checkout: { kind: 'branch' } });

    // Assert
    expect([writes, reviews, others, plans]).toEqual(['all', 'commits', null, null]);
  });
});
