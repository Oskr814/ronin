import { beforeEach, describe, expect, it, vi } from 'vitest';

const status = vi.fn();
const moved = vi.fn();
const ended = vi.fn();
const published: unknown[] = [];
let open: Array<{ changeId: string; workId: string; pr: number; headSha: string | null }> = [];

vi.mock('@platform/db/db.js', () => ({ getDb: () => ({}) }));
vi.mock('@platform/github/github.js', () => ({ getPullRequestStatus: (n: number) => status(n) }));
vi.mock('@platform/integrations/registry/registry.js', () => ({ connectionRegistry: () => ({}) }));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart' }) }));
vi.mock('@platform/events/bus.js', () => ({ publishQuietly: (_db: unknown, event: unknown) => void published.push(event) }));
vi.mock('@domains/model/outbox/outbox.js', () => ({ dispatchOutbox: async () => undefined }));
vi.mock('@domains/model/linked-changes.js', () => ({
  openLinkedPrs: async () => open,
  linkedPrMoved: (...args: unknown[]) => moved(...args),
  linkedPrEnded: (...args: unknown[]) => ended(...args),
}));

const { followLinkedPrs } = await import('./linked.js');

// The tick over the pull requests linked by hand (#945): open, it follows
// their head (#955), so a push from outside ronin reaches the dashboard.
describe('followLinkedPrs', () => {
  beforeEach(() => {
    status.mockReset();
    moved.mockReset();
    ended.mockReset();
    published.length = 0;
    open = [{ changeId: 'c1', workId: 'w1', pr: 212, headSha: 'abc123' }];
  });

  it('saves the new head of an open one and tells the dashboard', async () => {
    status.mockResolvedValue({ state: 'OPEN', headRefOid: 'def456' });
    moved.mockResolvedValue(true);

    await followLinkedPrs();

    expect(moved).toHaveBeenCalledWith({}, 'c1', 'def456');
    expect(published).toEqual([{ type: 'github', repo: 'northwind/shoppingcart', numbers: [212] }]);
    expect(ended).not.toHaveBeenCalled();
  });

  it('does nothing with an open one whose head is the same', async () => {
    status.mockResolvedValue({ state: 'OPEN', headRefOid: 'abc123' });

    await followLinkedPrs();

    expect(moved).not.toHaveBeenCalled();
    expect(published).toEqual([]);
  });

  it('still ends one that merged', async () => {
    status.mockResolvedValue({ state: 'MERGED', headRefOid: 'def456' });
    ended.mockResolvedValue(null);

    await followLinkedPrs();

    expect(ended).toHaveBeenCalledWith({}, 'northwind/shoppingcart', open[0], true);
    expect(moved).not.toHaveBeenCalled();
  });
});
