import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeCode } from '@platform/integrations/fakes/code.js';

// The repo's code integration is a fake one (#970).
let fake = new FakeCode();
vi.mock('@platform/integrations/registry/code-of.js', () => ({
  codeOf: async (repo: string) => ({
    connectionId: fake.connectionId,
    integration: 'fake',
    site: '',
    code: fake,
    project: { repo },
    change: (n: number) => fake.changeRef({ repo }, n),
  }),
}));
const pendingChanges = vi.fn();
vi.mock('@domains/review/companion/changes-store.js', () => ({ pendingChanges: (...args: unknown[]) => pendingChanges(...args) }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => ({}) }));
const workshopDiff = vi.fn();
vi.mock('@platform/git/workshop-commits.js', () => ({ workshopDiff: (...args: unknown[]) => workshopDiff(...args) }));
vi.mock('@platform/agents/workshop.js', () => ({ workshopDirFor: (branch: string) => `/repos/workshop-${branch}` }));
vi.mock('@platform/agents/repo-context.js', () => ({ withActiveRepo: (_entry: unknown, fn: () => unknown) => fn() }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));

const { CommitGone, commitFiles, commitsOf, resetCommitsCache, UNSENT } = await import('../commits.js');

// The commits of a PR in Archivos (#946): the PR's from its host, the unsent ones from the workshop.

const ENTRY = { productRepo: 'acme/product', productRepoPath: '/tmp/x' };
const PROJECT = { repo: 'acme/product' };
let A = '';
let PR = 0;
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

beforeEach(async () => {
  resetCommitsCache();
  fake = new FakeCode();
  fake.world.push(PROJECT, 'main', { 'src/a.ts': 'a\n' });
  A = fake.world.push(PROJECT, 'orden', { 'src/a.ts': 'b\n' }, { message: 'Ordenar', author: { id: 'u-beto', login: 'beto-dev' } });
  const ref = await fake.openChange({ project: PROJECT, branch: 'orden', base: 'main', title: 'Ordenar', body: '' });
  PR = Number(ref.id.split('#')[1]);
  pendingChanges.mockReset().mockResolvedValue([change(U1, 'Poner 5'), change(U2, 'Poner 6')]);
  workshopDiff.mockReset().mockResolvedValue([FILE]);
});

describe('a PR’s commits in Archivos', () => {
  it('lists the PR’s commits and the unsent ones, oldest first', async () => {
    // Act
    const view = await commitsOf(ENTRY, PR);

    // Assert
    expect(view.commits).toEqual([expect.objectContaining({ sha: A, subject: 'Ordenar', author: 'beto-dev' })]);
    expect(view.unsent).toEqual([
      { sha: U1, subject: 'Poner 5', by: 'ana-dev', at: '2026-12-10T10:00:00Z', files: 1 },
      { sha: U2, subject: 'Poner 6', by: 'ana-dev', at: '2026-12-10T10:00:00Z', files: 1 },
    ]);
    expect(view.more).toBe(false);
  });

  it('reads a PR’s commit from its host once, and the unsent ones from the PR’s workshop', async () => {
    // Arrange
    const reads = vi.spyOn(fake, 'commitFiles');

    // Act
    const files = await commitFiles(ENTRY, PR, A);
    await commitFiles(ENTRY, PR, A);
    await commitFiles(ENTRY, PR, U2);
    await commitFiles(ENTRY, PR, UNSENT);

    // Assert
    expect(files.map((f) => f.path)).toEqual(['src/a.ts']);
    expect(reads).toHaveBeenCalledTimes(1);
    expect(workshopDiff.mock.calls).toEqual([
      ['/repos/workshop-orden', `${U2}^`, U2],
      ['/repos/workshop-orden', `${U1}^`, U2],
    ]);
  });

  it('refuses a commit that is neither the PR’s nor an unsent one', async () => {
    // Arrange
    const reads = vi.spyOn(fake, 'commitFiles');

    // Act
    const other = await commitFiles(ENTRY, PR, 'f'.repeat(40)).catch((e: unknown) => e);
    pendingChanges.mockResolvedValue([]);
    const noneLeft = await commitFiles(ENTRY, PR, UNSENT).catch((e: unknown) => e);

    // Assert
    expect(other).toBeInstanceOf(CommitGone);
    expect(noneLeft).toBeInstanceOf(CommitGone);
    expect(reads).not.toHaveBeenCalled();
  });
});

describe('what came since the last visit (#955)', () => {
  it('reads the PR’s files from one of its commits to a later one, once', async () => {
    // Arrange
    const B = fake.world.push(PROJECT, 'orden', { 'src/b.ts': 'nuevo\n' }, { message: 'Sumar b' });
    const reads = vi.spyOn(fake, 'compareFiles');

    // Act
    const files = await commitFiles(ENTRY, PR, `${A}..${B}`);
    await commitFiles(ENTRY, PR, `${A}..${B}`);

    // Assert
    expect(files.map((f) => [f.path, f.status])).toEqual([['src/b.ts', 'added']]);
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it('refuses a range with a commit that isn’t the PR’s', async () => {
    // Arrange
    const reads = vi.spyOn(fake, 'compareFiles');

    // Act
    const other = await commitFiles(ENTRY, PR, `${'f'.repeat(40)}..${A}`).catch((e: unknown) => e);

    // Assert
    expect(other).toBeInstanceOf(CommitGone);
    expect(reads).not.toHaveBeenCalled();
  });
});
