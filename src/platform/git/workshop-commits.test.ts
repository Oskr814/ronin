import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { LiveCheckout } from './live-checkout.js';
import {
  bringCommits,
  commitChange,
  CommitRefused,
  hookSummary,
  discardCommits,
  dropBranch,
  dropEdits,
  keepCommits,
  SendRefused,
  sendCommits,
  undoCommit,
  workshopDiff,
} from './workshop-commits.js';

// A GitHub of its own (a bare repo), the shared clone, and the PR's
// workshop as a worktree of it: the layout without agent users.
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'workshop-commits-'));
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const origin = join(root, 'origin.git');
  const repo = join(root, 'repo');
  const dir = join(root, 'workshop');
  git(root, 'init', '--quiet', '--bare', '-b', 'main', origin);
  git(root, 'clone', '--quiet', origin, repo);
  git(repo, 'config', 'user.name', 'ronin');
  git(repo, 'config', 'user.email', 'ronin@example.test');
  writeFileSync(join(repo, 'app.css'), '.a { color: gray; }\n');
  writeFileSync(join(repo, 'list.ts'), 'export const n = 1;\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '--quiet', '-m', 'Filtro por fecha');
  git(repo, 'push', '--quiet', 'origin', 'main:feature');
  const base = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'worktree', 'add', '--quiet', '--detach', dir, base);
  const c: LiveCheckout = { dir, repo, user: null };

  return { c, base, git, origin, repo, dir };
}

// One of the repo's own hooks, as husky leaves them: shared by its worktrees.
function hook(t: ReturnType<typeof setup>, name: string, body: string) {
  const hooks = join(t.git(t.dir, 'rev-parse', '--path-format=absolute', '--git-common-dir'), 'hooks');
  mkdirSync(hooks, { recursive: true });
  writeFileSync(join(hooks, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

describe('the commits of changes asked of a PR', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
  });

  it('commits only the files the agent wrote, and nothing when they are as before', async () => {
    // Arrange
    writeFileSync(join(t.dir, 'app.css'), '.a { color: orange; }\n');
    writeFileSync(join(t.dir, 'next-env.d.ts'), '// the dev server\n');

    // Act
    const made = await commitChange(t.c, { paths: ['app.css'], subject: 'Color naranja', body: 'Pedido por @ana', branch: 'feature' });
    const none = await commitChange(t.c, { paths: ['list.ts'], subject: 'Nada', body: '', branch: 'feature' });

    // Assert
    expect(made?.files).toEqual(['app.css']);
    expect(t.git(t.dir, 'log', '-1', '--format=%s%n%b')).toBe('Color naranja\nPedido por @ana');
    expect(t.git(t.dir, 'status', '--porcelain')).toBe('?? next-env.d.ts');
    expect(none).toBeNull();
  });

  it('commits a file the agent deleted with git rm', async () => {
    // Arrange
    t.git(t.dir, 'rm', '--quiet', 'list.ts');

    // Act
    const made = await commitChange(t.c, { paths: ['list.ts'], subject: 'Sin la lista', body: '', branch: 'feature' });

    // Assert
    expect(made?.files).toEqual(['list.ts']);
    expect(existsSync(join(t.dir, 'list.ts'))).toBe(false);
    expect(t.git(t.dir, 'show', '--name-status', '--format=', 'HEAD')).toBe('D\tlist.ts');
  });

  it('brings back a file a failed change deleted, and leaves the next commit without it', async () => {
    // Arrange
    t.git(t.dir, 'rm', '--quiet', 'list.ts');
    await dropEdits(t.c, ['list.ts', 'Gone.ts']);
    writeFileSync(join(t.dir, 'app.css'), '.a { color: orange; }\n');

    // Act
    const made = await commitChange(t.c, { paths: ['app.css'], subject: 'Naranja', body: '', branch: 'feature' });

    // Assert
    expect(readFileSync(join(t.dir, 'list.ts'), 'utf8')).toBe('export const n = 1;\n');
    expect(t.git(t.dir, 'show', '--name-only', '--format=', made!.sha)).toBe('app.css');
    expect(t.git(t.dir, 'status', '--porcelain')).toBe('');
  });

  it('commits on the PR branch for a hook that refuses a detached HEAD, and leaves the workshop detached', async () => {
    // Arrange
    hook(t, 'pre-commit', '[ "$(git rev-parse --abbrev-ref HEAD)" = feature ] || { echo "Detached HEAD state" >&2; exit 1; }');
    writeFileSync(join(t.dir, 'app.css'), '.a { color: orange; }\n');

    // Act
    const made = await commitChange(t.c, { paths: ['app.css'], subject: 'Naranja', body: '', branch: 'feature' });

    // Assert
    expect(t.git(t.dir, 'rev-parse', 'HEAD')).toBe(made?.sha);
    expect(t.git(t.dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD');
    expect(t.git(t.dir, 'log', '-1', '--format=%s')).toBe('Naranja');
  });

  it('leaves nothing in the index when a hook refuses the commit', async () => {
    // Arrange
    hook(t, 'pre-commit', 'echo "lint falló" >&2; exit 1');
    writeFileSync(join(t.dir, 'app.css'), '.a { color: orange; }\n');

    // Act
    const made = commitChange(t.c, { paths: ['app.css'], subject: 'Naranja', body: '', branch: 'feature' });

    // Assert
    const error = await made.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CommitRefused);
    expect((error as CommitRefused).message).toBe('el hook del repositorio rechazó el commit: lint falló');
    expect((error as CommitRefused).output).toContain('lint falló');
    expect(t.git(t.dir, 'rev-parse', 'HEAD')).toBe(t.base);
    expect(t.git(t.dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD');
    expect(t.git(t.dir, 'diff', '--cached', '--name-only')).toBe('');
  });

  it('undoes only the last commit, and throws away what a change that failed wrote', async () => {
    // Arrange
    writeFileSync(join(t.dir, 'app.css'), '.a { color: orange; }\n');
    const first = (await commitChange(t.c, { paths: ['app.css'], subject: 'Naranja', body: '', branch: 'feature' }))!;
    writeFileSync(join(t.dir, 'list.ts'), 'export const n = 2;\n');
    const second = (await commitChange(t.c, { paths: ['list.ts'], subject: 'Dos', body: '', branch: 'feature' }))!;
    writeFileSync(join(t.dir, 'list.ts'), 'export const n = 3;\n');
    writeFileSync(join(t.dir, 'New.ts'), 'x\n');

    // Act
    await dropEdits(t.c, ['list.ts', 'New.ts']);
    const notLast = await undoCommit(t.c, first.sha).catch((e: unknown) => e);
    await undoCommit(t.c, second.sha);

    // Assert
    expect(notLast).toBeInstanceOf(SendRefused);
    expect(readFileSync(join(t.dir, 'list.ts'), 'utf8')).toBe('export const n = 1;\n');
    expect(existsSync(join(t.dir, 'New.ts'))).toBe(false);
    expect(t.git(t.dir, 'rev-parse', 'HEAD')).toBe(first.sha);
  });

  it('sends the changes as one commit on top of a head someone pushed meanwhile', async () => {
    // Arrange
    writeFileSync(join(t.dir, 'app.css'), '.a { color: orange; }\n');
    await commitChange(t.c, { paths: ['app.css'], subject: 'Naranja', body: '', branch: 'feature' });
    writeFileSync(join(t.dir, 'app.css'), '.a { color: orange; font-weight: bold; }\n');
    await commitChange(t.c, { paths: ['app.css'], subject: 'Negrita', body: '', branch: 'feature' });
    t.git(t.repo, 'checkout', '--quiet', '-b', 'other', t.base);
    writeFileSync(join(t.repo, 'list.ts'), 'export const n = 5;\n');
    t.git(t.repo, 'commit', '--quiet', '-am', 'Cinco');
    const head = t.git(t.repo, 'rev-parse', 'HEAD');
    t.git(t.repo, 'push', '--quiet', 'origin', 'other:feature');

    // Act
    const sha = await sendCommits(t.c, { base: t.base, head, headRef: 'feature', squash: { message: 'Naranja y negrita' } });

    // Assert
    expect(t.git(t.origin, 'rev-parse', 'feature')).toBe(sha);
    expect(t.git(t.origin, 'log', '--format=%s', 'feature')).toBe('Naranja y negrita\nCinco\nFiltro por fecha');
    expect(t.git(t.origin, 'show', 'feature:app.css')).toBe('.a { color: orange; font-weight: bold; }');
  });

  it('sends them as one commit for a hook that refuses a detached HEAD', async () => {
    // Arrange
    hook(t, 'pre-commit', '[ "$(git rev-parse --abbrev-ref HEAD)" = feature ] || exit 1');
    writeFileSync(join(t.dir, 'app.css'), '.a { color: orange; }\n');
    await commitChange(t.c, { paths: ['app.css'], subject: 'Naranja', body: '', branch: 'feature' });

    // Act
    const sha = await sendCommits(t.c, { base: t.base, head: t.base, headRef: 'feature', squash: { message: 'Naranja, en uno' } });

    // Assert
    expect(t.git(t.origin, 'log', '-1', '--format=%s', 'feature')).toBe('Naranja, en uno');
    expect(t.git(t.origin, 'rev-parse', 'feature')).toBe(sha);
    expect(t.git(t.dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD');
  });

  it('sends nothing, and keeps its commits, when they clash with the new head', async () => {
    // Arrange
    writeFileSync(join(t.dir, 'app.css'), '.a { color: orange; }\n');
    const mine = (await commitChange(t.c, { paths: ['app.css'], subject: 'Naranja', body: '', branch: 'feature' }))!;
    t.git(t.repo, 'checkout', '--quiet', '-b', 'other', t.base);
    writeFileSync(join(t.repo, 'app.css'), '.a { color: blue; }\n');
    t.git(t.repo, 'commit', '--quiet', '-am', 'Azul');
    const head = t.git(t.repo, 'rev-parse', 'HEAD');
    t.git(t.repo, 'push', '--quiet', 'origin', 'other:feature');

    // Act
    const sent = sendCommits(t.c, { base: t.base, head, headRef: 'feature', squash: null });

    // Assert
    await expect(sent).rejects.toThrow('chocan');
    expect(t.git(t.dir, 'rev-parse', 'HEAD')).toBe(mine.sha);
    expect(t.git(t.origin, 'rev-parse', 'feature')).toBe(head);
  });

  it('keeps them on a branch apart, or discards them, and goes back to where they started', async () => {
    // Arrange
    writeFileSync(join(t.dir, 'app.css'), '.a { color: orange; }\n');
    const mine = (await commitChange(t.c, { paths: ['app.css'], subject: 'Naranja', body: '', branch: 'feature' }))!;

    // Act
    const kept = await keepCommits(t.c, { base: t.base, branch: 'feature-vivo' });
    writeFileSync(join(t.dir, 'list.ts'), 'export const n = 9;\n');
    await commitChange(t.c, { paths: ['list.ts'], subject: 'Nueve', body: '', branch: 'feature' });
    await discardCommits(t.c, t.base);

    // Assert
    expect(kept).toBe(mine.sha);
    expect(t.git(t.origin, 'rev-parse', 'feature-vivo')).toBe(mine.sha);
    expect(t.git(t.dir, 'rev-parse', 'HEAD')).toBe(t.base);
    expect(readFileSync(join(t.dir, 'list.ts'), 'utf8')).toBe('export const n = 1;\n');
  });

  it('folds them into a commit of the PR, rewriting the ones after it, and pushes with a lease (#1028)', async () => {
    // Arrange
    t.git(t.repo, 'checkout', '--quiet', '-b', 'pr', t.base);
    writeFileSync(join(t.repo, 'list.ts'), 'export const n = 2;\n');
    t.git(t.repo, 'commit', '--quiet', '-am', 'Dos');
    const head = t.git(t.repo, 'rev-parse', 'HEAD');
    t.git(t.repo, 'push', '--quiet', 'origin', 'pr:feature');
    t.git(t.dir, 'checkout', '--quiet', '--detach', head);
    writeFileSync(join(t.dir, 'app.css'), '.a { color: orange; }\n');
    await commitChange(t.c, { paths: ['app.css'], subject: 'Naranja', body: '', branch: 'feature' });

    // Act
    const sha = await sendCommits(t.c, { base: head, head, headRef: 'feature', squash: null, into: t.base });

    // Assert
    expect(t.git(t.origin, 'rev-parse', 'feature')).toBe(sha);
    expect(t.git(t.origin, 'log', '--format=%s', 'feature')).toBe('Dos\nFiltro por fecha');
    expect(t.git(t.origin, 'show', 'feature~1:app.css')).toBe('.a { color: orange; }');
    expect(t.git(t.origin, 'show', 'feature:list.ts')).toBe('export const n = 2;');
  });

  it('sends nothing into a commit the PR no longer has', async () => {
    // Arrange
    writeFileSync(join(t.dir, 'app.css'), '.a { color: orange; }\n');
    const mine = (await commitChange(t.c, { paths: ['app.css'], subject: 'Naranja', body: '', branch: 'feature' }))!;

    // Act
    const sent = sendCommits(t.c, { base: t.base, head: t.base, headRef: 'feature', squash: null, into: mine.sha });

    // Assert
    await expect(sent).rejects.toThrow('ya no está');
    expect(t.git(t.dir, 'rev-parse', 'HEAD')).toBe(mine.sha);
    expect(t.git(t.origin, 'rev-parse', 'feature')).toBe(t.base);
  });

  it('brings the kept ones back on top of the new head, or leaves them on their branch when they clash (#1028)', async () => {
    // Arrange
    writeFileSync(join(t.dir, 'app.css'), '.a { color: orange; }\n');
    const mine = (await commitChange(t.c, { paths: ['app.css'], subject: 'Naranja', body: '', branch: 'feature' }))!;
    await keepCommits(t.c, { base: t.base, branch: 'feature-vivo' });
    t.git(t.repo, 'checkout', '--quiet', '-b', 'pr', t.base);
    writeFileSync(join(t.repo, 'list.ts'), 'export const n = 2;\n');
    t.git(t.repo, 'commit', '--quiet', '-am', 'Dos');
    const head = t.git(t.repo, 'rev-parse', 'HEAD');
    t.git(t.repo, 'push', '--quiet', 'origin', 'pr:feature');

    // Act
    const brought = await bringCommits(t.c, { branch: 'feature', kept: 'feature-vivo', shas: [mine.sha] });
    await discardCommits(t.c, brought.base);
    writeFileSync(join(t.repo, 'app.css'), '.a { color: blue; }\n');
    t.git(t.repo, 'commit', '--quiet', '-am', 'Azul');
    t.git(t.repo, 'push', '--quiet', 'origin', 'pr:feature');
    const clash = await bringCommits(t.c, { branch: 'feature', kept: 'feature-vivo', shas: [mine.sha] }).catch((e: unknown) => e);
    await dropBranch(t.repo, 'feature-vivo');
    await dropBranch(t.repo, 'feature-vivo');

    // Assert
    expect(brought.base).toBe(head);
    expect(brought.shas).toHaveLength(1);
    expect(t.git(t.dir, 'rev-parse', `${brought.shas[0]}^`)).toBe(head);
    expect(clash).toBeInstanceOf(SendRefused);
    expect(String(clash)).toContain('siguen en la rama feature-vivo');
    expect(t.git(t.dir, 'status', '--porcelain')).toBe('');
    expect(t.git(t.origin, 'branch', '--list', 'feature-vivo')).toBe('');
  });

  it('reads what one commit changed, and what several together did, without touching the clone (#946)', async () => {
    // Arrange
    writeFileSync(join(t.dir, 'app.css'), '.a { color: orange; }\n');
    const first = (await commitChange(t.c, { paths: ['app.css'], subject: 'Naranja', body: '', branch: 'feature' }))!;
    writeFileSync(join(t.dir, 'New.ts'), 'export const x = 1;\n');
    const second = (await commitChange(t.c, { paths: ['New.ts'], subject: 'Nuevo', body: '', branch: 'feature' }))!;
    writeFileSync(join(t.dir, 'list.ts'), 'export const n = 9;\n');

    // Act
    const one = await workshopDiff(t.dir, `${second.sha}^`, second.sha);
    const both = await workshopDiff(t.dir, `${first.sha}^`, second.sha);

    // Assert
    expect(one).toEqual([{ path: 'New.ts', status: 'added', additions: 1, deletions: 0, patch: '@@ -0,0 +1 @@\n+export const x = 1;' }]);
    expect(both.map((f) => [f.path, f.status, f.additions, f.deletions])).toEqual([
      ['New.ts', 'added', 1, 0],
      ['app.css', 'modified', 1, 1],
    ]);
    expect(t.git(t.dir, 'status', '--porcelain')).toBe('M list.ts');
  });
});

describe('what a refused commit says', () => {
  it('takes the first line that reads as an error, without colors or the hook manager', () => {
    // Arrange
    const output = [
      '\x1b[32m✔\x1b[39m Preparing lint-staged...',
      '/w/apps/web/src/mapper.ts',
      '  174:8  error  Unsafe assignment of an `any` value  @typescript-eslint/no-unsafe-assignment',
      'husky - pre-commit script failed (code 1)',
    ].join('\n');

    // Act
    const why = hookSummary(output);

    // Assert
    expect(why).toBe('174:8  error  Unsafe assignment of an `any` value  @typescript-eslint/no-unsafe-assignment');
  });

  it('falls back to the last line it printed', () => {
    // Act
    const why = hookSummary('Rama inválida: HEAD\nhusky - pre-commit script failed (code 1)\n');

    // Assert
    expect(why).toBe('Rama inválida: HEAD');
  });
});
