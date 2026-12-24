import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL } from '@platform/db/testing.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import { fakeRepo } from '@domains/model/__tests__/fake-repo.js';
import { REPO } from './helpers.js';

// Which pull request a turn in Cambiar works on: the one the base has, and
// GitHub's only when it has none.

const fake = vi.hoisted(() => ({ repo: null as unknown }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => fake.repo }));

const { withActiveRepo } = await import('@platform/agents/repo-context.js');
const { changeOps } = await import('../change-ops.js');

const BRANCH = 'arregla-el-carrito';

describe.skipIf(!TEST_DATABASE_URL)('the pull request of a turn in Cambiar', () => {
  const db = useTestDb(['repo_changes', 'repo_reads', 'pr_changes']);
  let repo: ReturnType<typeof fakeRepo>;

  beforeEach(() => {
    repo = fakeRepo(REPO);
    fake.repo = repo;
  });

  const refused = () =>
    withActiveRepo({ productRepo: REPO, productRepoPath: '/tmp/x' } as never, () =>
      changeOps({ db: db(), repo: REPO, branch: BRANCH, dir: '/tmp/x/w', user: null, conversation: 'c1', label: 'chat c1' }).refused('ana-dev'),
    );

  it("is the one the base has, though GitHub's limit is out", async () => {
    // Arrange
    await db().insertInto('repo_reads').values({ repo: REPO, read_at: new Date().toISOString() }).execute();
    await db()
      .insertInto('repo_changes')
      .values({ repo: REPO, number: 51, position: 0, state: 'open', title: 'Cupón', shown: JSON.stringify({ headRefName: BRANCH }), closes: '[]' })
      .execute();
    const list = vi.spyOn(repo.code, 'listChanges').mockRejectedValue(new Error('secondary rate limit'));

    // Act
    const why = await refused();

    // Assert
    expect(why).toBeNull();
    expect(list).not.toHaveBeenCalled();
  });

  it('is asked of GitHub when the base has none', async () => {
    // Arrange
    await repo.open({ branch: BRANCH, number: 51 });

    // Act
    const why = await refused();

    // Assert
    expect(why).toBeNull();
  });

  it('is none when neither has it', async () => {
    // Act
    const why = await refused();

    // Assert
    expect(why).toBe('la rama ya no tiene un cambio abierto');
  });
});
