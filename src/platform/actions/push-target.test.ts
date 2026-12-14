import { describe, it, expect, vi, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { RunScope } from './catalog.js';

// git.push with the name the repository's rules ask for (#991): the agent
// names ronin's branch before its first commit, and ronin keeps which of
// its branches it is. Invented names.
const REPO = 'northwind/shoppingcart';
vi.mock('../agents/repo-context.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../agents/repo-context.js')>()),
  activeRepo: () => ({ productRepo: REPO, productRepoPath: '/tmp' }),
}));
const named = vi.fn();
vi.mock('../git/branch-names.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../git/branch-names.js')>();
  return {
    ...real,
    nameBranch: async (repo: string, ronin: string, branch: string) => {
      named(repo, ronin, branch);
      real.setBranchNames(repo, { [ronin]: branch });
    },
  };
});

const { pushTarget } = await import('./push-target.js');
const { rootCheckout } = await import('./executors.js');
const { clearBranchNames, setBranchNames } = await import('../git/branch-names.js');

const run = promisify(execFile);
const git = async (cwd: string, ...args: string[]) => (await run('git', args, { cwd })).stdout.trim();

// The repository with its main, ronin's clone of it, and the run's
// checkout of the slice's branch, which isn't on the repository yet.
async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'ronin-push-target-'));
  const origin = join(root, 'origin.git');
  const repo = join(root, 'repo');
  await run('git', ['init', '-q', '--bare', origin]);
  await run('git', ['clone', '-q', origin, repo]);
  await git(repo, 'config', 'user.name', 'ronin');
  await git(repo, 'config', 'user.email', 'ronin@example.com');
  await writeFile(join(repo, 'a.txt'), 'base\n');
  await git(repo, 'add', '.');
  await git(repo, 'commit', '-qm', 'base');
  await git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  const baseSha = await git(repo, 'rev-parse', 'HEAD');
  await git(repo, 'checkout', '-qb', 'ronin/eng-12/slice-1');
  const scope: RunScope = {
    headRef: 'ronin/eng-12/slice-1',
    startSha: baseSha,
    push: { mode: 'branch', baseSha, remoteSha: null },
    threads: [],
    triggers: [],
    allowed: ['git.push'],
  };

  return { origin, repo, scope, checkout: rootCheckout(repo, repo) };
}

afterEach(() => {
  clearBranchNames();
  named.mockClear();
});

describe('pushTarget', () => {
  it("pushes ronin's name when the agent kept it", async () => {
    const { scope, checkout } = await setup();

    const target = await pushTarget(scope, checkout);

    expect(target).toBe('ronin/eng-12/slice-1');
    expect(named).not.toHaveBeenCalled();
  });

  it('on the first push, takes the name the agent gave the branch and keeps which one it is', async () => {
    const { origin, repo, scope } = await setup();
    const agentRepo = join(dirname(repo), 'agent');
    await git(dirname(repo), 'clone', '-q', '--branch', 'main', origin, agentRepo);
    await git(agentRepo, 'switch', '-qc', 'feat/eng-12-exportar-pedidos-a-csv');
    await git(agentRepo, 'remote', 'set-url', 'origin', join(dirname(repo), 'unreachable.git'));
    const checkout = rootCheckout(agentRepo, repo);

    const target = await pushTarget(scope, checkout);

    expect(target).toBe('feat/eng-12-exportar-pedidos-a-csv');
    expect(named).toHaveBeenCalledWith(REPO, 'ronin/eng-12/slice-1', 'feat/eng-12-exportar-pedidos-a-csv');
  });

  it('keeps pushing to the name it already has', async () => {
    const { repo, scope, checkout } = await setup();
    setBranchNames(REPO, { 'ronin/eng-12/slice-1': 'feat/eng-12-exportar-pedidos-a-csv' });
    await git(repo, 'switch', '-qc', 'feat/eng-12-exportar-pedidos-a-csv');

    const target = await pushTarget(scope, checkout);

    expect(target).toBe('feat/eng-12-exportar-pedidos-a-csv');
    expect(named).not.toHaveBeenCalled();
  });

  it('refuses another name once the branch is on the repository', async () => {
    const { repo, scope, checkout } = await setup();
    setBranchNames(REPO, { 'ronin/eng-12/slice-1': 'feat/eng-12-exportar-pedidos-a-csv' });
    await git(repo, 'switch', '-qc', 'feat/eng-12-otro-nombre');

    const refused = pushTarget(scope, checkout);

    await expect(refused).rejects.toThrow('git switch "feat/eng-12-exportar-pedidos-a-csv"');
  });

  it('refuses a name another branch of the repository already has', async () => {
    const { repo, scope, checkout } = await setup();
    await git(repo, 'switch', '-qc', 'feat/eng-12-exportar-pedidos-a-csv');
    await git(repo, 'push', '-q', 'origin', `${scope.startSha}:refs/heads/feat/eng-12-exportar-pedidos-a-csv`);

    const refused = pushTarget(scope, checkout);

    await expect(refused).rejects.toThrow('elige otro nombre');
    expect(named).not.toHaveBeenCalled();
  });
});
