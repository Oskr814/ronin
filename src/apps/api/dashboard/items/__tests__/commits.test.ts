import { beforeEach, describe, expect, it, vi } from 'vitest';

const getPrCommits = vi.fn();
const getCommitFiles = vi.fn();
const getPrHead = vi.fn();
vi.mock('@platform/github/github.js', () => ({
  MAX_PR_COMMITS: 250,
  getPrCommits: (...args: unknown[]) => getPrCommits(...args),
  getCommitFiles: (...args: unknown[]) => getCommitFiles(...args),
  getPrHead: (...args: unknown[]) => getPrHead(...args),
}));
const pendingChanges = vi.fn();
vi.mock('@domains/review/companion/changes-store.js', () => ({ pendingChanges: (...args: unknown[]) => pendingChanges(...args) }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => ({}) }));
const workshopDiff = vi.fn();
vi.mock('@platform/git/workshop-commits.js', () => ({ workshopDiff: (...args: unknown[]) => workshopDiff(...args) }));
vi.mock('@platform/agents/workshop.js', () => ({ workshopDirFor: (branch: string) => `/repos/workshop-${branch}` }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));

const { CommitGone, commitFiles, commitsOf, resetCommitsCache, UNSENT } = await import('../commits.js');

// The commits of a PR in Archivos (#946): the PR's from GitHub, the unsent ones from the workshop.

const ENTRY = { productRepo: 'acme/product', productRepoPath: '/tmp/x' };
const A = 'a'.repeat(40);
const U1 = '1'.repeat(40);
const U2 = '2'.repeat(40);
const FILE = { path: 'src/a.ts', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-a\n+b' };
const change = (sha: string, subject: string) => ({
  commitSha: sha,
  subject,
  request: subject,
  askedBy: 'ana-dev',
  askedAt: '2026-12-10T10:00:00Z',
  files: ['src/a.ts'],
});

beforeEach(() => {
  resetCommitsCache();
  getPrCommits.mockReset().mockResolvedValue([{ sha: A, subject: 'Ordenar', author: 'beto-dev', date: '2026-12-09T10:00:00Z' }]);
  getCommitFiles.mockReset().mockResolvedValue([FILE]);
  getPrHead.mockReset().mockResolvedValue({ headRefName: 'orden' });
  pendingChanges.mockReset().mockResolvedValue([change(U1, 'Poner 5'), change(U2, 'Poner 6')]);
  workshopDiff.mockReset().mockResolvedValue([FILE]);
});

describe('a PR’s commits in Archivos', () => {
  it('lists the PR’s commits and the unsent ones, oldest first', async () => {
    // Act
    const view = await commitsOf(ENTRY, 849);

    // Assert
    expect(view.commits.map((c) => c.sha)).toEqual([A]);
    expect(view.unsent).toEqual([
      { sha: U1, subject: 'Poner 5', by: 'ana-dev', at: '2026-12-10T10:00:00Z', files: 1 },
      { sha: U2, subject: 'Poner 6', by: 'ana-dev', at: '2026-12-10T10:00:00Z', files: 1 },
    ]);
    expect(view.more).toBe(false);
  });

  it('reads a PR’s commit from GitHub once, and the unsent ones from the PR’s workshop', async () => {
    // Act
    await commitFiles(ENTRY, 849, A);
    await commitFiles(ENTRY, 849, A);
    await commitFiles(ENTRY, 849, U2);
    await commitFiles(ENTRY, 849, UNSENT);

    // Assert
    expect(getCommitFiles).toHaveBeenCalledTimes(1);
    expect(workshopDiff.mock.calls).toEqual([
      ['/repos/workshop-orden', `${U2}^`, U2],
      ['/repos/workshop-orden', `${U1}^`, U2],
    ]);
  });

  it('refuses a commit that is neither the PR’s nor an unsent one', async () => {
    // Act
    const other = await commitFiles(ENTRY, 849, 'f'.repeat(40)).catch((e: unknown) => e);
    pendingChanges.mockResolvedValue([]);
    const noneLeft = await commitFiles(ENTRY, 849, UNSENT).catch((e: unknown) => e);

    // Assert
    expect(other).toBeInstanceOf(CommitGone);
    expect(noneLeft).toBeInstanceOf(CommitGone);
    expect(getCommitFiles).not.toHaveBeenCalled();
  });
});
