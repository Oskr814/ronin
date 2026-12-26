import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Access } from '@domains/access/types.js';
import type { ItemRef } from '../types.js';

// Someone opens an item, or comes back to it: what's read again from its source.
const ENTRY = { productRepo: 'northwind/shoppingcart', productRepoPath: '/tmp/x' };
const item = vi.hoisted(() => ({ ref: null as unknown }));
const freshDetail = vi.hoisted(() => vi.fn());
const freshFiles = vi.hoisted(() => vi.fn());
vi.mock('../service/context.js', () => ({ itemRef: async () => item.ref && { entry: ENTRY, ref: item.ref, changedSince: 7 } }));
vi.mock('../detail.js', () => ({ freshDetail }));
vi.mock('../files.js', () => ({ freshFiles }));

const { lookAt, MAX_AGE_MS } = await import('../service/look.js');
const ACCESS = {} as Access;
const looking = (ref: ItemRef | null, look: 'open' | 'focus') => {
  item.ref = ref;

  return lookAt(ACCESS, 'northwind/shoppingcart#4', look);
};

beforeEach(() => {
  freshDetail.mockReset().mockResolvedValue(true);
  freshFiles.mockReset().mockResolvedValue(false);
});

describe('looking at an item', () => {
  it("reads its page and its pull request's files, by how old they may be", async () => {
    const ref: ItemRef = { kind: 'issue', number: 4, pr: 12 };

    expect(await looking(ref, 'open')).toEqual({ read: true });
    await looking(ref, 'focus');

    expect(freshDetail.mock.calls).toEqual([
      [ENTRY, ref, MAX_AGE_MS.open, 7],
      [ENTRY, ref, MAX_AGE_MS.focus, 7],
    ]);
    expect(freshFiles.mock.calls.map(([, pr]) => pr)).toEqual([12, 12]);
  });

  it('says when what the page has is recent enough', async () => {
    freshDetail.mockResolvedValue(false);

    expect(await looking({ kind: 'issue', number: 4 }, 'focus')).toEqual({ read: false });
    expect(freshFiles).not.toHaveBeenCalled();
  });

  it('goes on without the files when they cannot be read, and knows what is not an item', async () => {
    freshFiles.mockRejectedValue(new Error('HTTP 502'));

    expect(await looking({ kind: 'pr', number: 12 }, 'open')).toEqual({ read: true });
    expect(await looking(null, 'open')).toBeNull();
  });
});
