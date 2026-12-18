import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error: plain JS next to ronin-act, without types.
import { gitArgs, refusal } from '../../bin/ronin-git.mjs';

// git, only to read, in the chat's folder (#959): what passes, what is
// refused before git runs, and that it runs in a repository.

const BIN = resolve('bin/ronin-git');

describe('ronin-git', () => {
  it('lets through the subcommands that read, with their options and paths', () => {
    // Arrange
    const reads = [
      ['log', '--oneline', '-3'],
      ['log', '-p', '-S', 'total', '--', 'src/cart.ts'],
      ['show', 'HEAD~1:src/cart.ts'],
      ['diff', 'main..HEAD', '--stat'],
      ['blame', '-L', '10,20', 'src/cart.ts'],
      ['status', '--short'],
      ['grep', '-n', '-o', 'total'],
      ['diff', '--output-indicator-new=+', 'HEAD'],
      ['log', '--', '--output'],
    ];

    // Act
    const refused = reads.map(refusal);

    // Assert
    expect(refused).toEqual(reads.map(() => null));
  });

  it('refuses what writes, runs another program or leaves the repository, abbreviated too', () => {
    // Arrange
    const writes = [
      [],
      ['commit', '-m', 'x'],
      ['push'],
      ['checkout', 'main'],
      ['branch', 'nueva'],
      ['config', 'core.pager', 'sh'],
      ['-c', 'core.pager=sh', 'log'],
      ['log', '--output=src/cart.ts'],
      ['diff', '--outp', 'src/cart.ts'],
      ['diff', '--no-index', '/etc/passwd', 'a'],
      ['diff', '--ext-diff'],
      ['grep', '-O', 'total'],
      ['grep', '-nO', 'total'],
      ['grep', '--open-files-in-pager=vi', 'total'],
    ];

    // Act
    const refused: Array<string | null> = writes.map(refusal);

    // Assert
    expect(refused.filter((why) => why === null)).toEqual([]);
    expect(refused[1]).toContain('solo lee');
    expect(refused[7]).toContain('--output');
  });

  it('runs git without a pager or the index lock', () => {
    // Act
    const args = gitArgs(['status']);

    // Assert
    expect(args).toEqual(['--no-pager', '--no-optional-locks', '-c', 'core.fsmonitor=false', 'status']);
  });

  it('reads a repository, and refuses a write without running git', () => {
    // Arrange
    const dir = mkdtempSync(join(tmpdir(), 'ronin-git-'));
    const git = (...args: string[]) =>
      execFileSync('git', args, {
        cwd: dir,
        env: { ...process.env, GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@example.test', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@example.test' },
      });
    git('init', '--quiet');
    writeFileSync(join(dir, 'a.txt'), 'uno\n');
    git('add', 'a.txt');
    git('commit', '--quiet', '-m', 'Primero');
    const run = (...args: string[]) => spawnSync(process.execPath, [BIN, ...args], { cwd: dir, encoding: 'utf8' });

    // Act
    const log = run('log', '--format=%s');
    const written = run('diff', '--output=b.txt', 'HEAD');
    const committed = run('commit', '--allow-empty', '-m', 'Segundo');

    // Assert
    expect([log.status, log.stdout]).toEqual([0, 'Primero\n']);
    expect(written.status).toBe(2);
    expect(written.stderr).toContain('--output');
    expect(committed.status).toBe(2);
    expect(readdirSync(dir).sort()).toEqual(['.git', 'a.txt']);
    expect(run('log', '--format=%s').stdout).toBe('Primero\n');
  });
});
