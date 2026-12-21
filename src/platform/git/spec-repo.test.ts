import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { config } from '../config/config.js';
import {
  commitSpecCheckout,
  dropSpecBranch,
  ensureSpecRepo,
  mergeSpecBranch,
  SpecBranchMoved,
  specCheckout,
  specCommitChanges,
  specFilesAt,
  specHistory,
  SpecMergeConflict,
  specRepoDir,
  startSpecBranch,
  takeSpecHead,
  type SpecCheckout,
} from './spec-repo.js';

// Without agents' users: the clones are ronin's own, as in a personal install.
const TOUR = 'shoppingcart/2026-12-20-tour';
const COUPONS = 'shoppingcart/2026-12-18-cupones';

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'spec-repo-'));
  (config as { specsDir: string }).specsDir = join(root, 'specs');
  const git = (repo: string, ...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();

  return { root, git };
}

function write(c: SpecCheckout, path: string, text: string) {
  const file = join(c.dir, path);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, text);
}

// A spec's branch and its clone, with ronin's first answer taken.
async function specWith(repo: string, root: string, branch: string, folder: string, text: string) {
  const base = await startSpecBranch(repo, branch);
  const c = await specCheckout(repo, branch, join(root, branch.replace(/\//g, '-')), null);
  write(c, `${folder}/spec.md`, text);
  await commitSpecCheckout(c, folder, 'Borrador');
  const head = await takeSpecHead(repo, branch, c, base);

  return { c, base, head };
}

describe('the specs repo of a workspace', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
  });

  it('is made once, bare, with main on an empty commit', async () => {
    const first = await ensureSpecRepo('northwind');

    const again = await ensureSpecRepo('northwind');

    expect(again).toBe(first);
    expect(t.git(first, 'rev-parse', '--is-bare-repository')).toBe('true');
    expect(t.git(first, 'ls-tree', 'main')).toBe('');
    expect(t.git(first, 'rev-list', '--count', 'main')).toBe('1');
  });

  it('refuses a workspace name that is not a folder name', () => {
    const bad = () => specRepoDir('../otro');

    expect(bad).toThrow(/no sirve como nombre/);
  });

  it('takes the answers written in the clone into the spec’s branch, and lists them', async () => {
    const repo = await ensureSpecRepo('northwind');
    const { c, head: first } = await specWith(repo, t.root, 'spec/tour', TOUR, '# Tour\n');
    write(c, `${TOUR}/spec.md`, '# Tour\n\nR1. Empieza en el catálogo.\n');
    write(c, `${TOUR}/design.md`, '# Cómo\n');
    write(c, 'fuera.md', 'no es del spec\n');
    await commitSpecCheckout(c, TOUR, 'R1 y el diseño');

    const second = await takeSpecHead(repo, 'spec/tour', c, first);

    expect(t.git(repo, 'rev-parse', 'spec/tour')).toBe(second);
    expect((await specHistory(repo, 'spec/tour', TOUR)).map((x) => [x.subject, x.files])).toEqual([
      ['R1 y el diseño', [`${TOUR}/design.md`, `${TOUR}/spec.md`]],
      ['Borrador', [`${TOUR}/spec.md`]],
    ]);
    expect(await specFilesAt(repo, 'spec/tour', TOUR)).toEqual([
      { path: `${TOUR}/design.md`, content: '# Cómo\n' },
      { path: `${TOUR}/spec.md`, content: '# Tour\n\nR1. Empieza en el catálogo.\n' },
    ]);
  });

  it('commits nothing when the answer left the folder as it was', async () => {
    const repo = await ensureSpecRepo('northwind');
    const { c } = await specWith(repo, t.root, 'spec/tour', TOUR, '# Tour\n');

    const sha = await commitSpecCheckout(c, TOUR, 'Nada');

    expect(sha).toBeNull();
  });

  it('shows what one answer changed, file by file', async () => {
    const repo = await ensureSpecRepo('northwind');
    const { c, head } = await specWith(repo, t.root, 'spec/tour', TOUR, '# Tour\n\nR3. Se cierra.\n');
    write(c, `${TOUR}/spec.md`, '# Tour\n\nR3. Se cierra y no vuelve a aparecer.\n');
    write(c, `${TOUR}/prototipos/1-catalogo.html`, '<p>Paso 1</p>\n');
    await commitSpecCheckout(c, TOUR, 'R3');
    const sha = await takeSpecHead(repo, 'spec/tour', c, head);

    const changes = await specCommitChanges(repo, sha, TOUR);

    expect(changes.map((x) => [x.path, x.status])).toEqual([
      [`${TOUR}/prototipos/1-catalogo.html`, 'added'],
      [`${TOUR}/spec.md`, 'modified'],
    ]);
    expect(changes[1].patch).toContain('-R3. Se cierra.');
    expect(changes[1].patch).toContain('+R3. Se cierra y no vuelve a aparecer.');
  });

  it('refuses a clone’s head when the branch moved since, and leaves the branch as it was', async () => {
    const repo = await ensureSpecRepo('northwind');
    const { c, base, head } = await specWith(repo, t.root, 'spec/tour', TOUR, '# Tour\n');
    write(c, `${TOUR}/spec.md`, '# Tour\n\nOtra versión.\n');
    await commitSpecCheckout(c, TOUR, 'Otra');

    const take = takeSpecHead(repo, 'spec/tour', c, base);

    await expect(take).rejects.toBeInstanceOf(SpecBranchMoved);
    expect(t.git(repo, 'rev-parse', 'spec/tour')).toBe(head);
  });

  it('merges two specs written at once into main, each in its folder', async () => {
    const repo = await ensureSpecRepo('northwind');
    const [tour, coupons] = await Promise.all([
      specWith(repo, t.root, 'spec/tour', TOUR, '# Tour\n'),
      specWith(repo, t.root, 'spec/cupones', COUPONS, '# Cupones\n'),
    ]);

    await mergeSpecBranch(repo, 'spec/tour', 'Aprobado: Tour');
    const main = await mergeSpecBranch(repo, 'spec/cupones', 'Aprobado: Cupones');

    expect(t.git(repo, 'rev-parse', 'main')).toBe(main);
    expect(t.git(repo, 'ls-tree', '-r', '--name-only', 'main').split('\n')).toEqual([`${COUPONS}/spec.md`, `${TOUR}/spec.md`]);
    expect((await specHistory(repo, 'main', TOUR)).map((x) => x.sha)).toContain(tour.head);
    expect((await specHistory(repo, 'main', COUPONS)).map((x) => x.sha)).toContain(coupons.head);
    expect((await specCommitChanges(repo, main, COUPONS)).map((x) => x.path)).toEqual([`${COUPONS}/spec.md`]);
  });

  it('merges a branch already in main once', async () => {
    const repo = await ensureSpecRepo('northwind');
    await specWith(repo, t.root, 'spec/tour', TOUR, '# Tour\n');
    const first = await mergeSpecBranch(repo, 'spec/tour', 'Aprobado: Tour');

    const again = await mergeSpecBranch(repo, 'spec/tour', 'Aprobado: Tour');

    expect(again).toBe(first);
  });

  it('refuses to merge two specs that wrote the same file', async () => {
    const repo = await ensureSpecRepo('northwind');
    await specWith(repo, t.root, 'spec/tour', TOUR, '# Tour\n');
    await specWith(repo, t.root, 'spec/tour-bis', TOUR, '# Otro tour\n');
    const main = await mergeSpecBranch(repo, 'spec/tour', 'Aprobado: Tour');

    const merge = mergeSpecBranch(repo, 'spec/tour-bis', 'Aprobado: Otro tour');

    await expect(merge).rejects.toBeInstanceOf(SpecMergeConflict);
    expect(t.git(repo, 'rev-parse', 'main')).toBe(main);
  });

  it('drops a branch once its spec is approved, and its commits stay in main', async () => {
    const repo = await ensureSpecRepo('northwind');
    const { head } = await specWith(repo, t.root, 'spec/tour', TOUR, '# Tour\n');
    await mergeSpecBranch(repo, 'spec/tour', 'Aprobado: Tour');

    await dropSpecBranch(repo, 'spec/tour');

    expect(t.git(repo, 'branch', '--list', 'spec/tour')).toBe('');
    expect((await specHistory(repo, 'main', TOUR)).map((x) => x.sha)).toContain(head);
  });
});
