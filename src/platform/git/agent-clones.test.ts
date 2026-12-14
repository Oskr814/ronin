import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, describe, expect, it, vi } from 'vitest';

const root = mkdtempSync(join(tmpdir(), 'ronin-agent-clones-'));
const entry = { productRepo: 'northwind/shoppingcart', productRepoPath: join(root, 'repo'), worktreeBasePath: join(root, 'worktrees') };
const run = promisify(execFile);

// Git for real, without the agent's user: chown and chmod don't matter here.
vi.mock('../host/host.js', () => ({
  host: () => ({
    fs: { rm: (p: string, o: object) => rm(p, o), mkdir: (p: string, o: object) => mkdir(p, o) },
    exec: async (file: string, args: string[], opts: { cwd?: string } = {}) => {
      if (file !== 'git') return { stdout: '', stderr: '' };
      const { stdout, stderr } = await run('git', args, { cwd: opts.cwd, encoding: 'utf8' });
      return { stdout, stderr };
    },
  }),
}));
vi.mock('../agents/repo-context.js', () => ({ activeRepo: () => entry }));
vi.mock('../agents/agent-user.js', () => ({ asAgent: (_user: unknown, opts: object) => opts }));
vi.mock('@platform/integrations/registry/identities.js', () => ({ commitIdentity: () => null }));
vi.mock('./product-git.js', () => ({ fetchPrHead: async () => {} }));

const { agentCloneAt } = await import('./agent-clones.js');

const user = { name: 'agent-1', uid: 0, gid: 0, home: root };
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();

// The shared repo: a clone of an origin with main, as ronin keeps them.
const origin = join(root, 'origin');
execFileSync('git', ['init', '--quiet', '-b', 'main', origin]);
git(origin, 'commit', '--quiet', '--allow-empty', '-m', 'first');
git(origin, 'commit', '--quiet', '--allow-empty', '-m', 'second');
execFileSync('git', ['clone', '--quiet', origin, entry.productRepoPath]);
const mainSha = git(origin, 'rev-parse', 'main');
const firstSha = git(origin, 'rev-parse', 'main~1');

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('agentCloneAt', () => {
  it('checks out origin/main detached, at its commit', async () => {
    const dir = join(root, 'clone-main');

    await agentCloneAt(dir, 'origin/main', user);

    expect(git(dir, 'rev-parse', 'HEAD')).toBe(mainSha);
    expect(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD');
  });

  it('checks out a SHA', async () => {
    const dir = join(root, 'clone-sha');

    await agentCloneAt(dir, firstSha, user);

    expect(git(dir, 'rev-parse', 'HEAD')).toBe(firstSha);
  });

  it("takes the base from the shared repo's own branch when it has no origin/<base>", async () => {
    const shared = join(root, 'shared-without-remote');
    execFileSync('git', ['clone', '--quiet', origin, shared]);
    git(shared, 'checkout', '--quiet', '-b', 'develop');
    git(shared, 'update-ref', '-d', 'refs/remotes/origin/main');
    entry.productRepoPath = shared;
    const dir = join(root, 'clone-local-branch');

    await agentCloneAt(dir, 'origin/develop', user);

    expect(git(dir, 'rev-parse', 'HEAD')).toBe(mainSha);
    entry.productRepoPath = join(root, 'repo');
  });

  it('says which ref is missing, not that --detach takes no path', async () => {
    const dir = join(root, 'clone-missing');

    const failed = agentCloneAt(dir, 'origin/nope', user);

    await expect(failed).rejects.toThrow(/No se encontró origin\/nope/);
    await expect(failed).rejects.not.toThrow(/path argument/);
  });
});
