import { execFile } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StagedChange } from '@domains/model/staged.js';
import type { TrackingIssue } from '@domains/model/types.js';

// ronin publishes what a task's run staged (#1220): GitHub as a bare repo,
// and ronin's clone of it with the staged commit under its ref.

let repoPath = '';
vi.mock('@platform/agents/repo-context.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/agents/repo-context.js')>()),
  activeRepo: () => ({ productRepo: 'northwind/shoppingcart', productRepoPath: repoPath }),
}));
const openChange = vi.fn(async (..._args: unknown[]) => ({ number: 52, url: 'https://github.com/northwind/shoppingcart/pull/52' }));
vi.mock('@domains/model/writes.js', () => ({ modelWrites: () => ({ openChange }) }));
const dropStaged = vi.fn(async (..._args: unknown[]) => {});
vi.mock('@domains/model/staged.js', () => ({ dropStaged: (...args: unknown[]) => dropStaged(...args), stagedFor: async () => [] }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => ({}) }));
const notifyBlocker = vi.fn(async (..._args: unknown[]) => {});
vi.mock('@platform/notify/notifier.js', () => ({ notifyBlocker: (...args: unknown[]) => notifyBlocker(...args) }));
const setState = vi.fn(async (..._args: unknown[]) => {});
vi.mock('../work.js', () => ({ setState: (...args: unknown[]) => setState(...args), targetOf: (i: TrackingIssue) => i.number }));

const { publishStaged, refusal } = await import('./publish.js');

const run = promisify(execFile);
const git = async (cwd: string, ...args: string[]) => (await run('git', args, { cwd })).stdout.trim();
const ISSUE = { number: 9, url: 'https://github.com/northwind/shoppingcart/issues/9' } as TrackingIssue;

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'ronin-publish-'));
  const origin = join(root, 'origin.git');
  repoPath = join(root, 'repo');
  await run('git', ['init', '-q', '--bare', origin]);
  await run('git', ['clone', '-q', origin, repoPath]);
  await git(repoPath, 'config', 'user.name', 'ronin');
  await git(repoPath, 'config', 'user.email', 'ronin@example.com');
  await writeFile(join(repoPath, 'a.txt'), 'base\n');
  await git(repoPath, 'add', '.');
  await git(repoPath, 'commit', '-qm', 'base');
  await git(repoPath, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  await writeFile(join(repoPath, 'b.txt'), 'parte\n');
  await git(repoPath, 'add', '.');
  await git(repoPath, 'commit', '-qm', 'parte');
  const sha = await git(repoPath, 'rev-parse', 'HEAD');
  await git(repoPath, 'update-ref', 'refs/ronin/staged/ronin/9/slice-1', sha);
  await git(repoPath, 'reset', '-q', '--hard', 'HEAD~1');
  const staged: StagedChange = {
    taskId: '41',
    position: 1,
    branch: 'ronin/9/slice-1',
    base: 'main',
    sha,
    lease: null,
    title: 'Parte 1',
    body: 'Cuerpo',
    closes: true,
  };

  return { origin, sha, staged };
}

beforeEach(() => vi.clearAllMocks());

describe('publishing what a run staged (#1220)', () => {
  it('pushes the branch, opens its pull request as the run would have, and forgets it', async () => {
    // Arrange
    const { origin, sha, staged } = await setup();

    // Act
    const done = await publishStaged(ISSUE, staged);

    // Assert
    expect(done).toBe(true);
    expect(await git(origin, 'rev-parse', 'refs/heads/ronin/9/slice-1')).toBe(sha);
    expect(openChange).toHaveBeenCalledWith(9, 0, { branch: 'ronin/9/slice-1', base: 'main', title: 'Parte 1', body: 'Cuerpo', draft: false, closes: true });
    expect(dropStaged).toHaveBeenCalledWith({}, '41');
    expect(await git(repoPath, 'for-each-ref', 'refs/ronin/staged')).toBe('');
  });

  it('only pushes the branch of a run that asked for no pull request, and goes on from a push already made', async () => {
    // Arrange
    const { origin, sha, staged } = await setup();
    await git(repoPath, 'push', '-q', 'origin', `${sha}:refs/heads/ronin/9/slice-1`);

    // Act
    const done = await publishStaged(ISSUE, { ...staged, title: null, body: null });

    // Assert
    expect(done).toBe(true);
    expect(await git(origin, 'rev-parse', 'refs/heads/ronin/9/slice-1')).toBe(sha);
    expect(openChange).not.toHaveBeenCalled();
  });

  it('blocks the work, saying why, when someone pushed to the branch meanwhile, and keeps what was staged', async () => {
    // Arrange
    const { origin, staged } = await setup();
    await git(repoPath, 'push', '-q', 'origin', 'HEAD:refs/heads/ronin/9/slice-1');
    const theirs = await git(origin, 'rev-parse', 'refs/heads/ronin/9/slice-1');

    // Act
    const done = await publishStaged(ISSUE, staged);

    // Assert
    expect(done).toBe(false);
    expect(await git(origin, 'rev-parse', 'refs/heads/ronin/9/slice-1')).toBe(theirs);
    expect(notifyBlocker).toHaveBeenCalledWith(
      expect.objectContaining({ cause: 'needs_info', waitingFor: 'task', excerpt: expect.stringContaining('alguien subió') }),
    );
    expect(setState).toHaveBeenCalledWith(9, 'blocked');
    expect(dropStaged).not.toHaveBeenCalled();
    expect(openChange).not.toHaveBeenCalled();
  });

  it("says what the repository refused, in a person's words", () => {
    // Act
    const reason = refusal(' ! [remote rejected] ronin/9/slice-1 -> ronin/9/slice-1 (protected branch hook declined)\n');

    // Assert
    expect(reason).toBe('el repositorio la rechazó (protected branch hook declined)');
  });
});
