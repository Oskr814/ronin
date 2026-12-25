import { expect, it } from 'vitest';
import { sameIdentity } from '../contract/common.js';
import { expectIntegrationError } from './common.js';
import type { CodeContext } from './code-change.js';

// What a change carries and how it's listed (#970, contract/code-content.ts),
// part of the code battery (code.ts).

export function describeChangeContent({ h, open }: CodeContext): void {
  const code = () => h().integration;

  it('lista los cambios por estado, rama y base, con lo que cierran', async () => {
    const issue = await h().world.issue();
    const a = await open({ title: 'A', body: `Closes #${issue}` });
    const b = await open({ title: 'B' });
    await h().world.approve(b.ref, h().person);
    await code().merge(b.ref, h().person);

    const open_ = await code().listChanges(h().project);
    const merged = await code().listChanges(h().project, { state: 'merged' });
    const byBranch = await code().listChanges(h().project, { state: 'all', branch: a.branch });
    const byPrefix = await code().listChanges(h().project, { branchPrefix: 'contract/', base: h().base });

    expect(open_.map((c) => c.ref.id)).toEqual([a.ref.id]);
    expect(code().changeRef(h().project, open_[0]!.number).id).toBe(a.ref.id);
    expect(open_[0]).toMatchObject({ closes: [`${h().project.repo}#${issue}`], mergeCommitSha: null, branch: a.branch });
    expect(merged.map((c) => c.ref.id)).toEqual([b.ref.id]);
    expect(merged[0]!.mergeCommitSha).toBeTruthy();
    expect(byBranch.map((c) => c.ref.id)).toEqual([a.ref.id]);
    expect(byPrefix.map((c) => c.ref.id)).toEqual([a.ref.id]);
  });

  it('lista hasta los que se piden', async () => {
    const a = await open({ title: 'A' });
    const b = await open({ title: 'B' });

    const one = await code().listChanges(h().project, { first: 1 });
    const all = await code().listChanges(h().project);

    expect(one).toHaveLength(1);
    expect(all.map((c) => c.ref.id).sort()).toEqual([a.ref.id, b.ref.id].sort());
  });

  it('lista los de una cuenta', async (ctx) => {
    const identity = code().actor.identity;
    if (!identity || sameIdentity(identity, h().person)) return ctx.skip();

    const { ref } = await open();

    const mine = await code().listChanges(h().project, { author: identity });
    const others = await code().listChanges(h().project, { author: h().person });

    expect(mine.map((c) => c.ref.id)).toEqual([ref.id]);
    expect(others).toEqual([]);
  });

  it('da los archivos del cambio con su diff contra la base', async () => {
    const base = await h().world.push(h().base, { 'src/a.ts': 'uno\ndos\ntres\n', 'src/viejo.ts': 'adiós\n' });
    const { ref, sha } = await open({ files: { 'src/a.ts': 'uno\nDOS\ntres\n', 'src/b.ts': 'nuevo\n', 'src/viejo.ts': null } });

    const { headSha, baseSha, author, files, truncated } = await code().changeFiles(ref);
    const change = await code().getChange(ref);

    expect([headSha, baseSha, truncated]).toEqual([sha, base, false]);
    expect(author).toEqual(change.author);
    expect(change.changedFiles).toBe(files.length);
    expect(files.map((f) => [f.path, f.status, f.additions, f.deletions])).toEqual([
      ['src/a.ts', 'modified', 1, 1],
      ['src/b.ts', 'added', 1, 0],
      ['src/viejo.ts', 'removed', 0, 1],
    ]);
    expect(files[0]!.patch).toMatch(/^@@ -1,3 \+1,3 @@/);
    expect(files[0]!.patch).toContain('-dos\n+DOS');
  });

  it('da los commits del cambio, del más viejo al más nuevo, y lo que cambió cada uno', async () => {
    const { ref, branch, sha: first } = await open({ files: { 'src/a.ts': 'uno\n' } });
    const second = await h().world.push(branch, { 'src/b.ts': 'dos\n' });

    const commits = await code().changeCommits(ref);
    const files = await code().commitFiles(h().project, second);

    expect(commits.map((c) => c.sha)).toEqual([first, second]);
    expect(commits.every((c) => typeof c.subject === 'string' && !c.subject.includes('\n'))).toBe(true);
    expect(files.map((f) => [f.path, f.status])).toEqual([['src/b.ts', 'added']]);
  });

  it('da lo que cambió de un commit a otro más nuevo', async () => {
    const { branch, sha: first } = await open({ files: { 'src/a.ts': 'uno\n' } });
    await h().world.push(branch, { 'src/b.ts': 'dos\n' });
    const third = await h().world.push(branch, { 'src/a.ts': 'UNO\n', 'src/c.ts': 'tres\n' });

    const files = await code().compareFiles(h().project, first, third);

    expect(files.map((f) => [f.path, f.status])).toEqual([
      ['src/a.ts', 'modified'],
      ['src/b.ts', 'added'],
      ['src/c.ts', 'added'],
    ]);
  });

  it('da el texto de un archivo en un commit, y not_found si no está', async () => {
    const { sha } = await open({ files: { 'docs/léeme.md': '# Hola\n\nCon tildes: ñandú\n' } });

    const text = await code().fileAt(h().project, sha, 'docs/léeme.md');

    expect(text).toBe('# Hola\n\nCon tildes: ñandú\n');
    await expectIntegrationError(code().fileAt(h().project, sha, 'docs/no-existe.md'), 'not_found');
  });

  it('da todos los archivos de un commit, sin las carpetas, y not_found si el commit no está', async () => {
    const { sha } = await open({ files: { 'docs/guías/uso.md': 'ñ\n', 'src/a.ts': 'uno\n' } });

    const tree = await code().treeAt(h().project, sha);

    const size = (path: string) => tree.files.find((f) => f.path === path)?.size;
    expect(tree.more).toBe(false);
    expect(size('docs/guías/uso.md')).toBe(3);
    expect(size('src/a.ts')).toBe(4);
    expect(size('docs')).toBeUndefined();
    await expectIntegrationError(code().treeAt(h().project, '0'.repeat(40)), 'not_found');
  });

  it('lee lo que dice cada cambio en cualquier estado, o solo los abiertos, el último primero, hasta el tope', async () => {
    const first = await open({ title: 'Uno PROJ-1' });
    const second = await open({ title: 'Dos', body: 'Closes PROJ-2' });
    await code().closeChange(first.ref, null);

    const all = await code().changeTexts(h().project, { first: 100 });
    const onlyOpen = await code().changeTexts(h().project, { first: 100, state: 'open' });
    const one = await code().changeTexts(h().project, { first: 1 });
    const later = await code().changeTexts(h().project, { first: 100, since: new Date(Date.now() + 3_600_000 * 24 * 365 * 50) });

    const of = (branch: string) => all.changes.find((c) => c.branch === branch);
    expect(of(first.branch)).toMatchObject({ title: 'Uno PROJ-1', state: 'closed' });
    expect(of(second.branch)).toMatchObject({ title: 'Dos', state: 'open' });
    expect(of(second.branch)!.body).toContain('Closes PROJ-2');
    expect(onlyOpen.changes.every((c) => c.state === 'open')).toBe(true);
    expect(onlyOpen.changes.map((c) => c.branch)).toContain(second.branch);
    expect(one).toMatchObject({ more: true });
    expect(one.changes).toHaveLength(1);
    expect(later).toEqual({ changes: [], more: false });
  });

  it('dice si el cambio viene de otro repositorio', async () => {
    const { ref } = await open();

    const [listed] = await code().listChanges(h().project, { branch: (await code().getChange(ref)).branch });

    expect(listed!.fromFork).toBe(false);
  });
}
