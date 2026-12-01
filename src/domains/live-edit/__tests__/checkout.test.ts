import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { changedPaths, discard, finish, FinishRefused, keep, pendingFiles, reset, restore, resume, snapshot, splitPatch } from '../checkout.js';
import type { LiveCheckout } from '../types.js';

// A GitHub of its own (a bare repo), the shared clone, and the preview's
// checkout as a worktree of it: the layout without agent users.
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'live-checkout-'));
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const origin = join(root, 'origin.git');
  const repo = join(root, 'repo');
  const dir = join(root, 'preview');
  git(root, 'init', '--quiet', '--bare', '-b', 'main', origin);
  git(root, 'clone', '--quiet', origin, repo);
  git(repo, 'config', 'user.name', 'ronin');
  git(repo, 'config', 'user.email', 'ronin@example.test');
  writeFileSync(join(repo, 'app.css'), '.a { color: gray; }\n');
  writeFileSync(join(repo, '.gitignore'), 'node_modules\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '--quiet', '-m', 'Filtro por fecha');
  git(repo, 'push', '--quiet', 'origin', 'main:feature');
  const base = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'worktree', 'add', '--quiet', '--detach', dir, base);
  const c: LiveCheckout = { dir, repo, user: null };

  return { c, base, git, origin, repo, dir };
}

describe('the preview checkout of a live session', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
  });

  it('takes a photo of what changed, new files included and ignored ones left out', async () => {
    const before = await snapshot(t.c);
    writeFileSync(join(t.dir, 'app.css'), '.a { color: orange; }\n');
    writeFileSync(join(t.dir, 'New.tsx'), 'export const x = 1;\n');
    execFileSync('mkdir', ['-p', join(t.dir, 'node_modules')]);
    writeFileSync(join(t.dir, 'node_modules', 'big.js'), 'x');

    const after = await snapshot(t.c);

    expect((await changedPaths(t.c, before, after)).sort()).toEqual(['New.tsx', 'app.css']);
    expect(t.git(t.dir, 'status', '--porcelain')).toContain('?? New.tsx');
  });

  it("goes back to a photo for the agent's files: changed ones as they were, new ones gone, the rest untouched", async () => {
    const before = await snapshot(t.c);
    writeFileSync(join(t.dir, 'app.css'), '.a { color: orange; }\n');
    writeFileSync(join(t.dir, 'New.tsx'), 'export const x = 1;\n');
    writeFileSync(join(t.dir, 'dev-server.cache'), 'x');

    await restore(t.c, before, ['app.css', 'New.tsx']);

    expect(readFileSync(join(t.dir, 'app.css'), 'utf8')).toBe('.a { color: gray; }\n');
    expect(existsSync(join(t.dir, 'New.tsx'))).toBe(false);
    expect(existsSync(join(t.dir, 'dev-server.cache'))).toBe(true);
  });

  it('lists the pending files with their lines, patch and the requests that touched them', async () => {
    writeFileSync(join(t.dir, 'app.css'), '.a { color: orange; }\n');
    writeFileSync(join(t.dir, 'New.tsx'), 'export const x = 1;\nexport const y = 2;\n');
    writeFileSync(join(t.dir, 'dev-server.cache'), 'x');
    const tree = await snapshot(t.c);

    const files = await pendingFiles(
      t.c,
      t.base,
      tree,
      new Map([
        ['app.css', [1, 3]],
        ['New.tsx', []],
      ]),
    );

    expect(files.map(({ patch: _, ...f }) => f).sort((a, b) => (a.path < b.path ? -1 : 1))).toEqual([
      { path: 'New.tsx', status: 'added', additions: 2, deletions: 0, requests: [] },
      { path: 'app.css', status: 'modified', additions: 1, deletions: 1, requests: [1, 3] },
    ]);
    expect(files.find((f) => f.path === 'app.css')!.patch).toMatch(/^@@ .*\n-\.a \{ color: gray; \}\n\+\.a \{ color: orange; \}/);
  });

  it("discards the agent's files back to the PR head, and leaves the dev server's", async () => {
    writeFileSync(join(t.dir, 'app.css'), '.a { color: orange; }\n');
    writeFileSync(join(t.dir, 'New.tsx'), 'x');
    writeFileSync(join(t.dir, 'dev-server.cache'), 'x');

    await discard(t.c, t.base, ['app.css', 'New.tsx']);

    expect(t.git(t.dir, 'status', '--porcelain')).toBe('?? dev-server.cache');
  });

  it('resets everything a session left behind', async () => {
    writeFileSync(join(t.dir, 'app.css'), '.a { color: orange; }\n');
    writeFileSync(join(t.dir, 'dev-server.cache'), 'x');

    await reset(t.c, t.base);

    expect(t.git(t.dir, 'status', '--porcelain')).toBe('');
  });

  it("finishes with a new commit of the agent's files on top of the PR head, pushed to its branch", async () => {
    writeFileSync(join(t.dir, 'app.css'), '.a { color: orange; }\n');
    writeFileSync(join(t.dir, 'dev-server.cache'), 'x');

    const sha = await finish(t.c, { base: t.base, head: t.base, headRef: 'feature', message: 'Botón con el color de marca', amend: false, paths: ['app.css'] });

    expect(t.git(t.origin, 'rev-parse', 'feature')).toBe(sha);
    expect(t.git(t.origin, 'rev-parse', `${sha}^`)).toBe(t.base);
    expect(t.git(t.origin, 'log', '-1', '--format=%s', 'feature')).toBe('Botón con el color de marca');
    expect(t.git(t.origin, 'show', '--name-only', '--format=', 'feature')).toBe('app.css');
  });

  it('finishes by correcting the last commit, with a forced push', async () => {
    writeFileSync(join(t.dir, 'app.css'), '.a { color: orange; }\n');

    const sha = await finish(t.c, { base: t.base, head: t.base, headRef: 'feature', message: 'Filtro por fecha', amend: true, paths: ['app.css'] });

    expect(t.git(t.origin, 'rev-parse', 'feature')).toBe(sha);
    expect(t.git(t.origin, 'rev-list', '--count', 'feature')).toBe('1');
    expect(t.git(t.origin, 'show', 'feature:app.css')).toBe('.a { color: orange; }');
  });

  it('puts a new commit on top of one someone pushed meanwhile', async () => {
    t.git(t.repo, 'checkout', '--quiet', '-b', 'other');
    writeFileSync(join(t.repo, 'other.txt'), 'x\n');
    t.git(t.repo, 'add', '-A');
    t.git(t.repo, 'commit', '--quiet', '-m', 'Otro cambio');
    const head = t.git(t.repo, 'rev-parse', 'HEAD');
    t.git(t.repo, 'push', '--quiet', 'origin', 'other:feature');
    writeFileSync(join(t.dir, 'app.css'), '.a { color: orange; }\n');

    const sha = await finish(t.c, { base: t.base, head, headRef: 'feature', message: 'Ajuste', amend: false, paths: ['app.css'] });

    expect(t.git(t.origin, 'rev-parse', `${sha}^`)).toBe(head);
  });

  it('refuses to correct the last commit once the PR moved, and keeps the changes', async () => {
    writeFileSync(join(t.dir, 'app.css'), '.a { color: orange; }\n');

    await expect(finish(t.c, { base: t.base, head: 'f'.repeat(40), headRef: 'feature', message: 'x', amend: true, paths: ['app.css'] })).rejects.toBeInstanceOf(
      FinishRefused,
    );

    expect(readFileSync(join(t.dir, 'app.css'), 'utf8')).toBe('.a { color: orange; }\n');
  });

  it('pushes nothing when someone pushed between reading the head and pushing', async () => {
    t.git(t.repo, 'commit', '--quiet', '--allow-empty', '-m', 'Alguien más');
    t.git(t.repo, 'push', '--quiet', 'origin', 'HEAD:feature');
    const theirs = t.git(t.repo, 'rev-parse', 'HEAD');
    writeFileSync(join(t.dir, 'app.css'), '.a { color: orange; }\n');

    await expect(finish(t.c, { base: t.base, head: t.base, headRef: 'feature', message: 'x', amend: false, paths: ['app.css'] })).rejects.toBeInstanceOf(
      FinishRefused,
    );

    expect(t.git(t.origin, 'rev-parse', 'feature')).toBe(theirs);
    expect(t.git(t.dir, 'rev-parse', 'HEAD')).toBe(t.base);
    expect(t.git(t.dir, 'status', '--porcelain')).toBe('M app.css');
  });
});

describe('what a session keeps when it closes without finishing', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
  });

  it("puts the agent's files on a branch apart, leaves the PR alone and the checkout at its head", async () => {
    writeFileSync(join(t.dir, 'app.css'), '.a { color: orange; }\n');
    writeFileSync(join(t.dir, 'dev-server.cache'), 'x');

    const sha = await keep(t.c, { base: t.base, paths: ['app.css'], branch: 'feature-vivo', message: 'Cambios sin guardar' });

    expect(t.git(t.origin, 'rev-parse', 'feature-vivo')).toBe(sha);
    expect(t.git(t.origin, 'rev-parse', 'feature')).toBe(t.base);
    expect(t.git(t.origin, 'show', '--name-only', '--format=', 'feature-vivo')).toBe('app.css');
    expect(t.git(t.dir, 'rev-parse', 'HEAD')).toBe(t.base);
    expect(t.git(t.dir, 'status', '--porcelain')).toBe('?? dev-server.cache');
  });

  it('takes them up again on top of the head as it is now, without a commit', async () => {
    writeFileSync(join(t.dir, 'app.css'), '.a { color: orange; }\n');
    const sha = await keep(t.c, { base: t.base, paths: ['app.css'], branch: 'feature-vivo', message: 'x' });

    const paths = await resume(t.c, sha);

    expect(paths).toEqual(['app.css']);
    expect(readFileSync(join(t.dir, 'app.css'), 'utf8')).toBe('.a { color: orange; }\n');
    expect(t.git(t.dir, 'rev-parse', 'HEAD')).toBe(t.base);
    expect(t.git(t.dir, 'status', '--porcelain')).toBe('M app.css');
  });

  it('refuses to take them up when they clash with the head, and leaves the checkout clean', async () => {
    writeFileSync(join(t.dir, 'app.css'), '.a { color: orange; }\n');
    const sha = await keep(t.c, { base: t.base, paths: ['app.css'], branch: 'feature-vivo', message: 'x' });
    writeFileSync(join(t.dir, 'app.css'), '.a { color: blue; }\n');
    t.git(t.dir, 'commit', '--quiet', '-am', 'Otro color');

    await expect(resume(t.c, sha)).rejects.toBeInstanceOf(FinishRefused);

    expect(t.git(t.dir, 'status', '--porcelain')).toBe('');
  });
});

describe('splitPatch', () => {
  it('splits git diff into one patch per file, from its first hunk', () => {
    const diff = [
      'diff --git a/x.css b/x.css',
      'index 1..2 100644',
      '--- a/x.css',
      '+++ b/x.css',
      '@@ -1 +1 @@',
      '-a',
      '+b',
      'diff --git a/y.ts b/y.ts',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/y.ts',
      '@@ -0,0 +1 @@',
      '+c',
      '',
    ].join('\n');

    const out = splitPatch(diff);

    expect(out.get('x.css')).toBe('@@ -1 +1 @@\n-a\n+b');
    expect(out.get('y.ts')).toBe('@@ -0,0 +1 @@\n+c');
  });
});
