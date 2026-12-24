import { describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL } from '@platform/db/testing.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import { fakeRepo } from '@domains/model/__tests__/fake-repo.js';
import { newConversation, REPO } from './helpers.js';

// What an item's conversation is about, read through the integrations.

const fake = vi.hoisted(() => ({ repo: null as unknown }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => fake.repo }));
vi.mock('@domains/model/repo-issues.js', () => ({
  readRepoIssue: async (n: number) => {
    if (n === 999) throw new Error('GitHub no responde');
    return { title: `Issue ${n}`, body: 'El cupón vence antes.', url: `https://github.com/${REPO}/issues/${n}` };
  },
  repoIssueComments: async () => [{ author: 'luis-qa', createdAt: new Date('2026-12-01T10:00:00Z'), body: 'Pasa en móvil' }],
}));

const { withActiveRepo } = await import('@platform/agents/repo-context.js');
const { aboutOf } = await import('../about.js');

describe.skipIf(!TEST_DATABASE_URL)('what a conversation is about', () => {
  const db = useTestDb(['conversations', 'repo_changes', 'repo_reads']);
  const about = (c: Awaited<ReturnType<typeof newConversation>>, branch: string | null) =>
    withActiveRepo({ productRepo: REPO, productRepoPath: '/tmp/x' } as never, () => aboutOf(db(), c, branch));

  it("is its issue with its comments, and its branch's change with its files", async () => {
    // Arrange
    const repo = fakeRepo(REPO);
    fake.repo = repo;
    await repo.open({ branch: 'arregla-el-carrito', title: 'Arregla el cupón', number: 51, files: { 'src/cart.ts': 'vence' } });
    const conversation = await newConversation(db());

    // Act
    const read = await about(conversation, 'arregla-el-carrito');

    // Assert
    expect(read.items).toEqual([
      expect.objectContaining({
        body: 'El cupón vence antes.',
        comments: [{ author: 'luis-qa', at: '2026-12-01T10:00:00.000Z', body: 'Pasa en móvil' }],
      }),
    ]);
    expect(read.change).toMatchObject({ key: '#51', title: 'Arregla el cupón', fromFork: false });
    expect(read.change!.files.map((f) => f.path)).toEqual(['src/cart.ts']);
  });

  const known = async (number: number) => {
    await db().insertInto('repo_reads').values({ repo: REPO, read_at: new Date().toISOString() }).execute();
    await db()
      .insertInto('repo_changes')
      .values({
        repo: REPO,
        number,
        position: 0,
        state: 'open',
        title: 'Cupón',
        shown: JSON.stringify({ headRefName: 'arregla-el-carrito' }),
        closes: '[]',
      })
      .execute();
  };

  it("reads the branch's change by the number the base has, without listing the repository's", async () => {
    // Arrange
    const repo = fakeRepo(REPO);
    fake.repo = repo;
    await repo.open({ branch: 'arregla-el-carrito', number: 51 });
    await known(51);
    const list = vi.spyOn(repo.code, 'listChanges');
    const conversation = await newConversation(db());

    // Act
    const read = await about(conversation, 'arregla-el-carrito');

    // Assert
    expect(read.change).toMatchObject({ key: '#51' });
    expect(list).not.toHaveBeenCalled();
  });

  it('looks for the open one when the one the base has was closed', async () => {
    // Arrange
    const repo = fakeRepo(REPO);
    fake.repo = repo;
    repo.code.world.closeByHand(await repo.open({ branch: 'arregla-el-carrito', number: 51 }));
    await repo.open({ branch: 'arregla-el-carrito', number: 52 });
    await known(51);
    const conversation = await newConversation(db());

    // Act
    const read = await about(conversation, 'arregla-el-carrito');

    // Assert
    expect(read.change).toMatchObject({ key: '#52' });
  });

  it('leaves out what can not be read, and the person gets an answer all the same', async () => {
    // Arrange
    fake.repo = fakeRepo(REPO);
    const conversation = await newConversation(db());
    await db()
      .updateTable('conversation_items')
      .set({ item: `${REPO}#999` })
      .where('conversation_id', '=', conversation.id)
      .execute();

    // Act
    const read = await about(conversation, null);

    // Assert
    expect(read).toEqual({ items: [], change: null });
  });
});
