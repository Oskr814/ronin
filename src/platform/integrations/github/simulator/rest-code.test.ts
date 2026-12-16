import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import { GithubClient } from '../client.js';
import { GithubCode, type GithubMergeMethod } from '../code.js';
import { startGithubSimulator, type RunningSimulator } from './server.js';

// The code of a pull request, from the simulator's git (#1018): the real
// adapter reads its files, commits, compare and contents, and the merge
// lands on the base branch as a real commit.

const REPO = 'northwind/shoppingcart';
const project = { repo: REPO };

let root: string;
let gh: RunningSimulator;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ronin-sim-code-'));
});

afterEach(async () => {
  await gh?.stop();
  rmSync(root, { recursive: true, force: true });
});

async function setup(opts: { gitRoot?: string; mergeMethod?: GithubMergeMethod } = {}) {
  gh = await startGithubSimulator(opts.gitRoot === undefined ? {} : { gitRoot: opts.gitRoot });

  const { sim } = gh;
  const bot = sim.addUser('ronin[bot]', { type: 'Bot' });
  const ana = sim.addUser('ana');
  const client = new GithubClient({ token: bot.token, baseUrl: gh.url, now: () => sim.clock.now() });
  const code = new GithubCode({
    connectionId: 'conn-github',
    client,
    profile: 'app',
    identity: { id: String(bot.user.id), login: 'ronin[bot]' },
    mergeMethod: opts.mergeMethod,
    now: () => sim.clock.now(),
    clientFor: async () => client,
  });

  return { sim, code, client, ana: ana.user };
}

const refOf = (number: number): ExternalRef => ({ connectionId: 'conn-github', kind: 'change', id: `${REPO}#${number}` });

describe('simulador de GitHub: el código de un pull request, desde git', () => {
  async function withPull(mergeMethod?: GithubMergeMethod) {
    const world = await setup({ gitRoot: root, mergeMethod });
    const { sim, ana } = world;
    sim.addRepo(REPO, { files: { 'README.md': 'hola\n', 'docs/uso.md': 'uso\n' } });
    const base = sim.repo(REPO).branches.get('main')!;
    const first = sim.git!.commit(REPO, 'demo', { 'README.md': 'hola mundo\n' }, 'Cambia el README');
    const head = sim.git!.commit(REPO, 'demo', { 'src/a.ts': 'export const a = 1;\n' }, 'Agrega a.ts');
    sim.syncRefs(REPO);
    const pr = sim.createPull(REPO, ana, { title: 'Demo', head: 'demo', base: 'main' });

    return { ...world, base, first, head, pr };
  }

  it('lists the files of a pull request with their patch', async () => {
    const { code, pr, base, head } = await withPull();

    const files = await code.changeFiles(refOf(pr.number));

    expect(files.headSha).toBe(head);
    expect(files.baseSha).toBe(base);
    expect(files.truncated).toBe(false);
    expect(files.files).toEqual([
      { path: 'README.md', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-hola\n+hola mundo' },
      { path: 'src/a.ts', status: 'added', additions: 1, deletions: 0, patch: '@@ -0,0 +1 @@\n+export const a = 1;' },
    ]);
  });

  it('gives a renamed file with its previous path', async () => {
    const { sim, code } = await withPull();
    const sha = sim.git!.commit(REPO, 'demo', { 'docs/uso.md': null, 'docs/guia.md': 'uso\n' }, 'Renombra uso.md');

    const files = await code.commitFiles(project, sha);

    expect(files).toEqual([{ path: 'docs/guia.md', previousPath: 'docs/uso.md', status: 'renamed', additions: 0, deletions: 0 }]);
  });

  it('reads a file at the head, as json and raw', async () => {
    const { code, client, head } = await withPull();

    const text = await code.fileAt(project, head, 'README.md');
    const raw = await client.text(`/repos/${REPO}/contents/src/a.ts?ref=${head}`);

    expect(text).toBe('hola mundo\n');
    expect(raw).toBe('export const a = 1;\n');
  });

  it('lists a directory, and answers 404 for a path that is not there', async () => {
    const { client, code, head } = await withPull();

    const { data } = await client.rest<{ type: string; name: string; path: string }[]>('GET', `/repos/${REPO}/contents/docs?ref=${head}`);
    const missing = code.fileAt(project, head, 'nada.ts');

    expect(data).toEqual([expect.objectContaining({ type: 'file', name: 'uso.md', path: 'docs/uso.md' })]);
    await expect(missing).rejects.toMatchObject({ code: 'not_found' });
  });

  it('compares two commits as the pull request does', async () => {
    const { code, pr, base, head } = await withPull();

    const compared = await code.compareFiles(project, base, head);
    const files = await code.changeFiles(refOf(pr.number));

    expect(compared).toEqual(files.files);
  });

  it('gives the files of one commit', async () => {
    const { code, first } = await withPull();

    const files = await code.commitFiles(project, first);

    expect(files).toEqual([{ path: 'README.md', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-hola\n+hola mundo' }]);
  });

  it('lists the commits of the branch, oldest first', async () => {
    const { code, pr, first, head } = await withPull();

    const commits = await code.changeCommits(refOf(pr.number));

    expect(commits.map((c) => [c.sha, c.subject, c.authorName])).toEqual([
      [first, 'Cambia el README', 'GitHub simulado'],
      [head, 'Agrega a.ts', 'GitHub simulado'],
    ]);
    expect(commits[0]!.at).toBeInstanceOf(Date);
  });

  it('merges into main with the content of the head, in a commit with two parents', async () => {
    const { sim, code, pr, base, head } = await withPull();

    await code.merge(refOf(pr.number), null);
    const main = sim.repo(REPO).branches.get('main')!;
    const readme = await code.fileAt(project, main, 'README.md');
    const added = await code.fileAt(project, main, 'src/a.ts');

    expect(sim.pull(REPO, pr.number).pull.mergeCommitSha).toBe(main);
    expect((await code.changeFiles(refOf(pr.number))).files.map((f) => f.path)).toEqual(['README.md', 'src/a.ts']);
    expect(readme).toBe('hola mundo\n');
    expect(added).toBe('export const a = 1;\n');
    expect(sim.git!.isAncestor(REPO, head, main)).toBe(true);
    expect(sim.git!.isAncestor(REPO, base, main)).toBe(true);
  });

  it('squashes into one commit on main, without the branch in its history', async () => {
    const { sim, code, pr, base, head } = await withPull('squash');

    await code.merge(refOf(pr.number), null);
    const main = sim.repo(REPO).branches.get('main')!;
    const readme = await code.fileAt(project, main, 'README.md');
    const commits = await code.commitFiles(project, main);

    expect(readme).toBe('hola mundo\n');
    expect(commits.map((f) => f.path)).toEqual(['README.md', 'src/a.ts']);
    expect(sim.git!.isAncestor(REPO, head, main)).toBe(false);
    expect(sim.git!.isAncestor(REPO, base, main)).toBe(true);
  });

  it('does not merge a pull request in conflict with its base', async () => {
    const { sim, code, pr, ana } = await withPull();
    sim.git!.commit(REPO, 'otra', { 'README.md': 'chau\n' }, 'Otro README');
    sim.syncRefs(REPO);
    const other = sim.createPull(REPO, ana, { title: 'Otra', head: 'otra', base: 'main' });
    await code.merge(refOf(pr.number), null);
    const main = sim.repo(REPO).branches.get('main');

    const merging = code.merge(refOf(other.number), null);

    await expect(merging).rejects.toThrow(/not mergeable/);
    expect(sim.repo(REPO).branches.get('main')).toBe(main);
    expect(sim.pull(REPO, other.number).state).toBe('open');
  });
  it('reports a pull request whose base got a conflicting commit as not mergeable', async () => {
    const { sim, code, client, pr } = await withPull();
    const before = await code.getChange(refOf(pr.number));
    sim.git!.commit(REPO, 'main', { 'README.md': 'chau\n' }, 'Otro README en main');
    sim.syncRefs(REPO);

    const after = await code.getChange(refOf(pr.number));
    const { data } = await client.rest<{ mergeable: boolean | null; mergeable_state: string }>('GET', `/repos/${REPO}/pulls/${pr.number}`);

    expect(before.mergeable).toBe(true);
    expect(after.mergeable).toBe(false);
    expect(data).toMatchObject({ mergeable: false, mergeable_state: 'dirty' });
  });

  it('reports it mergeable again once its head takes the same change', async () => {
    const { sim, code, pr } = await withPull();
    sim.git!.commit(REPO, 'main', { 'README.md': 'chau\n' }, 'Otro README en main');
    sim.syncRefs(REPO);
    const conflicting = await code.getChange(refOf(pr.number));
    sim.git!.commit(REPO, 'demo', { 'README.md': 'chau\n' }, 'Toma el README de main');
    sim.syncRefs(REPO);

    const resolved = await code.getChange(refOf(pr.number));

    expect(conflicting.mergeable).toBe(false);
    expect(resolved.mergeable).toBe(true);
  });
});

describe('simulador de GitHub: el código de un pull request, sin git', () => {
  it('answers 404 for the code routes', async () => {
    const { sim, code, ana } = await setup();
    sim.addRepo(REPO);
    sim.push(REPO, 'demo');
    const pr = sim.createPull(REPO, ana, { title: 'Demo', head: 'demo', base: 'main' });

    const files = code.changeFiles(refOf(pr.number));
    const file = code.fileAt(project, sim.repo(REPO).branches.get('main')!, 'README.md');

    await expect(files).rejects.toMatchObject({ code: 'not_found' });
    await expect(file).rejects.toMatchObject({ code: 'not_found' });
  });
});
