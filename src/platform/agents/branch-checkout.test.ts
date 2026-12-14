import { beforeEach, describe, expect, it, vi } from 'vitest';

const removeBranchWorkshop = vi.fn();
vi.mock('./workshop.js', () => ({ removeBranchWorkshop: (...args: unknown[]) => removeBranchWorkshop(...args) }));

const removeWorktree = vi.fn();
vi.mock('../git/worktree.js', () => ({
  worktreeDirFor: (branch: string) => `/worktrees/${branch.replaceAll('/', '-')}`,
  removeWorktree: (...args: unknown[]) => removeWorktree(...args),
}));

const onDisk = new Set<string>();
vi.mock('../host/host.js', () => ({ host: () => ({ fs: { exists: async (path: string) => onDisk.has(path) } }) }));

const { removeBranchCheckout } = await import('./branch-checkout.js');

beforeEach(() => {
  vi.clearAllMocks();
  onDisk.clear();
  removeBranchWorkshop.mockResolvedValue(false);
  removeWorktree.mockResolvedValue(undefined);
});

describe('removeBranchCheckout (#996)', () => {
  it("removes the branch's workshop, where a run with agent users worked, without looking for a worktree it never had", async () => {
    removeBranchWorkshop.mockResolvedValue(true);

    await removeBranchCheckout('ronin/57/spike');

    expect(removeBranchWorkshop).toHaveBeenCalledWith('ronin/57/spike');
    expect(removeWorktree).not.toHaveBeenCalled();
  });

  it("removes the branch's worktree, where a run without agent users worked", async () => {
    onDisk.add('/worktrees/ronin-57-spike');

    await removeBranchCheckout('ronin/57/spike');

    expect(removeWorktree).toHaveBeenCalledWith('ronin/57/spike');
  });
});
