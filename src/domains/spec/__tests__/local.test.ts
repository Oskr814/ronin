import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { config } from '@platform/config/config.js';
import type { LiveCheckout } from '@platform/git/live-checkout.js';
import { specHistory } from '@platform/git/spec-repo.js';
import { folderInRepo, localBranchOf, localOps, localSpecDir, readyLocalSpec } from '../local.js';
import type { SpecSession } from '../store.js';

const SPEC_DIR = '.ronin-spec/shoppingcart/2026-12-21-descuentos-por-volumen';

// The product repo's clone at its base, as a worktree of ronin's own (no
// agents' users), and the workspace's specs git in a folder of its own.
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'spec-local-'));
  (config as { specsDir: string }).specsDir = join(root, 'specs');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const repo = join(root, 'repo');
  const dir = join(root, 'spec-session-s1');
  mkdirSync(repo);
  git(repo, 'init', '--quiet', '-b', 'main');
  git(repo, 'config', 'user.name', 'ronin');
  git(repo, 'config', 'user.email', 'ronin@example.test');
  writeFileSync(join(repo, 'cart.ts'), 'export const total = 0;\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '--quiet', '-m', 'Carrito');
  git(repo, 'worktree', 'add', '--quiet', '--detach', dir, 'HEAD');
  const product: LiveCheckout = { dir, repo, user: null };
  const row = { id: 's1', specRepo: '7', specDir: SPEC_DIR, baseSha: null } as SpecSession;

  return { root, git, product, row, dir };
}

const write = (dir: string, path: string, text: string) => {
  mkdirSync(join(dir, path, '..'), { recursive: true });
  writeFileSync(join(dir, path), text);
};

describe('a spec in the specs git, from its conversation (#1141)', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
  });

  it('names its folder by the repo and the topic, and its branch by the session', () => {
    // Act
    const dir = localSpecDir('northwind/shoppingcart', 'Descuentos por volumen', new Date('2026-12-21T10:00:00Z'));

    // Assert
    expect(dir).toBe(SPEC_DIR);
    expect(folderInRepo(dir)).toBe('shoppingcart/2026-12-21-descuentos-por-volumen');
    expect(localBranchOf('s1')).toBe('spec/s1');
  });

  it('puts the spec’s clone inside the product checkout, which its git leaves out', async () => {
    // Act
    const local = await readyLocalSpec(t.product, t.row);
    const again = await readyLocalSpec(t.product, { ...t.row, baseSha: local.base });

    // Assert
    expect(local.checkout.dir).toBe(join(t.dir, '.ronin-spec'));
    expect(t.git(local.checkout.dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('spec/s1');
    expect(t.git(t.dir, 'status', '--porcelain')).toBe('');
    expect(again).toEqual(local);
  });

  it('sees what an answer wrote in both, throws away what it wrote outside the folder, and keeps the draft with its paths', async () => {
    // Arrange
    const local = await readyLocalSpec(t.product, t.row);
    const ops = localOps(t.product, local, t.row);
    const before = await ops.snapshot();
    write(t.dir, `${SPEC_DIR}/spec.md`, '# Descuentos por volumen\n');
    write(t.dir, 'cart.ts', 'export const total = 1;\n');

    // Act
    const after = await ops.snapshot();
    const changed = await ops.changedPaths(before, after);
    await ops.restore(before, ['cart.ts']);
    const draft = await ops.draft(await ops.snapshot(), new Map([[`${SPEC_DIR}/spec.md`, 2]]));

    // Assert
    expect(changed.sort()).toEqual([`${SPEC_DIR}/spec.md`, 'cart.ts']);
    expect(t.git(t.dir, 'status', '--porcelain')).toBe('');
    expect(draft).toEqual([expect.objectContaining({ path: `${SPEC_DIR}/spec.md`, status: 'added', additions: 1, changedIn: 2 })]);
  });

  it('keeps each answer as a commit of the spec’s branch, and none when nothing changed', async () => {
    // Arrange
    const local = await readyLocalSpec(t.product, t.row);
    const ops = localOps(t.product, local, t.row);
    write(t.dir, `${SPEC_DIR}/spec.md`, '# Descuentos por volumen\n');

    // Act
    const first = await ops.publish('Borrador', null);
    write(t.dir, `${SPEC_DIR}/spec.md`, '# Descuentos por volumen\n\nR1. Por cliente.\n');
    const second = await ops.publish('R1', first);
    const none = await ops.publish('Nada', second);

    // Assert
    expect(first).toMatch(/^[0-9a-f]{40}$/);
    expect(none).toBeNull();
    expect((await specHistory(local.repo, 'spec/s1', folderInRepo(SPEC_DIR))).map((c) => [c.sha, c.subject])).toEqual([
      [second, 'R1'],
      [first, 'Borrador'],
    ]);
    expect(existsSync(join(t.root, 'specs', '7'))).toBe(true);
  });
});
