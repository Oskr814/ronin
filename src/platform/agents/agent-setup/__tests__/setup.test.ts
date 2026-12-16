import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { arch, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import { prepareAgentTools, pruneTools, toolsRoot, withToolsPath } from '../setup.js';

const exec = promisify(execFile);

let root: string;
let entry: RepoEntry;

const git = (...args: string[]) => exec('git', args, { cwd: entry.productRepoPath });

async function commit(files: Record<string, string>): Promise<void> {
  for (const [path, text] of Object.entries(files)) await writeFile(join(entry.productRepoPath, path), text);
  await git('add', '-A');
  await git('-c', 'user.name=ronin', '-c', 'user.email=ronin@example.com', 'commit', '-qm', 'x');
}

function manifest(setup: object): string {
  return JSON.stringify({ agent: { setup } });
}

const prepare = () => withActiveRepo(entry, () => prepareAgentTools());
const runs = async () => (await readFile(join(root, 'runs'), 'utf8').catch(() => '')).split('\n').filter(Boolean).length;
const counted = (run: string) => `echo x >> '${join(root, 'runs')}' && ${run}`;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ronin-agent-setup-'));
  const repo = join(root, 'northwind', 'shoppingcart', 'repo');
  await mkdir(repo, { recursive: true });
  entry = { productRepo: 'northwind/shoppingcart', productRepoPath: repo, worktreeBaseRef: 'main' };
  await git('init', '-q', '-b', 'main');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('prepareAgentTools', () => {
  it('has nothing to prepare without agent.setup', async () => {
    await commit({ 'ronin.app.json': '{"apps": {}}' });

    const tools = await prepare();

    expect(tools).toBeNull();
  });

  it("runs the setup once on the base branch's files, with HOME in the cache, and hands each run its PATH and env", async () => {
    const setup = {
      steps: [{ run: counted('test -f Gemfile.lock && echo "$HOME" > "$RONIN_TOOLS/home-was" && mkdir -p "$RONIN_TOOLS/bin"'), name: 'gemas' }],
      rerunOn: ['Gemfile.lock'],
      path: ['{{tools}}/bin'],
      env: { BUNDLE_PATH: '{{tools}}/bundle' },
    };
    await commit({ 'ronin.app.json': manifest(setup), 'Gemfile.lock': 'GEM\n' });

    const first = await prepare();
    const second = await prepare();

    expect(first?.status).toBe('ready');
    expect(first?.dir.startsWith(join(toolsRoot(entry), arch()))).toBe(true);
    expect(first?.env).toEqual({ RONIN_TOOLS: first?.dir, BUNDLE_PATH: `${first?.dir}/bundle` });
    expect(withToolsPath(first, '/usr/bin')).toBe(`${first?.dir}/bin:/usr/bin`);
    expect(first?.steps).toEqual(['gemas']);
    expect((await readFile(join(first!.dir, 'home-was'), 'utf8')).trim()).toBe(join(first!.dir, 'home'));
    expect(second).toEqual(first);
    expect(await runs()).toBe(1);
  });

  it('uses the manifest ronin keeps over the repo’s', async () => {
    await commit({ 'ronin.app.json': '{"apps": {}}' });
    entry = { ...entry, appManifest: { text: manifest({ steps: [{ run: 'true', name: 'de ronin' }] }), by: 'jefa', at: '2026-12-16T00:00:00Z' } };

    const tools = await prepare();

    expect(tools?.steps).toEqual(['de ronin']);
  });

  it('runs again, in a new version, when what rerunOn matches changes on the base branch, and not for other files', async () => {
    await commit({ 'ronin.app.json': manifest({ steps: [{ run: counted('true') }], rerunOn: ['Gemfile.lock'] }), 'Gemfile.lock': 'a', 'app.rb': '1' });
    const first = await prepare();
    await commit({ 'app.rb': '2' });
    const same = await prepare();
    await commit({ 'Gemfile.lock': 'b' });

    const next = await prepare();

    expect(same?.dir).toBe(first?.dir);
    expect(next?.dir).not.toBe(first?.dir);
    expect(next?.status).toBe('ready');
    expect(await runs()).toBe(2);
  });

  it('shares one build between runs that ask at the same time', async () => {
    await commit({ 'ronin.app.json': manifest({ steps: [{ run: counted('sleep 0.2') }] }) });

    const [a, b] = await Promise.all([prepare(), prepare()]);

    expect(a?.status).toBe('ready');
    expect(b).toEqual(a);
    expect(await runs()).toBe(1);
  });

  it("says why it failed, leaves no half-built version, and doesn't try again on every run", async () => {
    await commit({ 'ronin.app.json': manifest({ steps: [{ run: counted('echo falta gcc && exit 3') }] }) });

    const first = await prepare();
    const second = await prepare();

    expect(first?.status).toBe('failed');
    expect(first?.error).toContain('falta gcc');
    expect(second?.status).toBe('failed');
    expect(await readdir(join(toolsRoot(entry), arch()))).not.toContain(first!.dir.split('/').pop());
    expect(await runs()).toBe(1);
  });
});

describe('pruneTools', () => {
  it('keeps the newest versions and leaves one being built alone', async () => {
    const dir = join(root, 'tools');
    const versions = ['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb', 'cccccccccccccccc', 'dddddddddddddddd'];
    for (const [i, v] of versions.entries()) {
      await mkdir(join(dir, v), { recursive: true });
      await writeFile(join(dir, v, '.ronin-ready'), new Date(Date.UTC(2026, 11, i + 1)).toISOString());
    }
    await mkdir(join(dir, 'aaaaaaaaaaaaaaaa.lock'));

    const gone = await pruneTools(dir, 2);

    expect(gone).toBe(1);
    expect((await readdir(dir)).sort()).toEqual(['aaaaaaaaaaaaaaaa', 'aaaaaaaaaaaaaaaa.lock', 'cccccccccccccccc', 'dddddddddddddddd']);
  });
});
