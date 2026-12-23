import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeRepo, type FakeRepo } from '@domains/model/__tests__/fake-repo.js';

const moved = vi.fn();
const ended = vi.fn();
const shown = vi.fn();
const published: unknown[] = [];
let open: Array<{ changeId: string; workId: string; pr: number; headSha: string | null }> = [];

// The repo's code integration, the fake (#970).
const fake = vi.hoisted(() => ({ repo: null as unknown }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => fake.repo }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => ({}) }));
vi.mock('@platform/integrations/registry/registry.js', () => ({ connectionRegistry: () => ({}) }));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart' }) }));
vi.mock('@platform/events/bus.js', () => ({ publishQuietly: (_db: unknown, event: unknown) => void published.push(event) }));
vi.mock('@domains/model/outbox/outbox.js', () => ({ dispatchOutbox: async () => undefined }));
vi.mock('@domains/model/linked-changes.js', () => ({
  openLinkedPrs: async () => open,
  linkedPrMoved: (...args: unknown[]) => moved(...args),
  linkedPrEnded: (...args: unknown[]) => ended(...args),
  linkedPrShown: async (...args: unknown[]) => void shown(...args),
}));

const { followLinkedPrs } = await import('./linked.js');

let repo: FakeRepo;
let head: string;

// The tick over the pull requests linked by hand (#945): open, it follows
// their head (#955), so a push from outside ronin reaches the dashboard.
describe('followLinkedPrs', () => {
  beforeEach(async () => {
    moved.mockReset();
    ended.mockReset();
    published.length = 0;
    repo = fakeRepo('northwind/shoppingcart');
    fake.repo = repo;
    head = (await repo.code.getChange(await repo.open({ branch: 'feature/de-ana', number: 212 }))).headSha;
    open = [{ changeId: 'c1', workId: 'w1', pr: 212, headSha: head }];
  });

  it('saves the new head of an open one and tells the dashboard', async () => {
    // Arrange
    const pushed = repo.code.world.push(repo.project, 'feature/de-ana', { 'otro.md': 'más' });
    moved.mockResolvedValue(true);

    // Act
    await followLinkedPrs();

    // Assert
    expect(moved).toHaveBeenCalledWith({}, 'c1', pushed);
    expect(published).toEqual([{ type: 'github', repo: 'northwind/shoppingcart', numbers: [212] }]);
    expect(ended).not.toHaveBeenCalled();
  });

  it('does nothing with an open one whose head is the same', async () => {
    // Act
    await followLinkedPrs();

    // Assert
    expect(moved).not.toHaveBeenCalled();
    expect(published).toEqual([]);
  });

  it('still ends one that merged', async () => {
    // Arrange
    repo.code.world.mergeByHand(repo.change(212), { id: '7', login: 'ana' });
    ended.mockResolvedValue(null);

    // Act
    await followLinkedPrs();

    // Assert
    expect(ended).toHaveBeenCalledWith({}, 'northwind/shoppingcart', open[0], true);
    expect(moved).not.toHaveBeenCalled();
  });
});
