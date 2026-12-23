import { describe, expect, it, vi } from 'vitest';
import type { GithubRead } from '../github.js';
import type { ItemDetail } from '../types.js';

const info = vi.hoisted(() => vi.fn());
vi.mock('@platform/logger.js', () => ({ log: { info, error: vi.fn() } }));
const { detailDiff, repoDiff, sayMissed } = await import('../reconcile.js');

// What a whole read brought that the periodic queries hadn't seen (#1293).
describe('the reconciliation', () => {
  const pr = (number: number, over: object = {}) => ({ number, title: 'El total', checks: [{ name: 'test', outcome: 'pending' }], ...over });
  const read = (prs: object[], openIssues: object[] = []) =>
    ({ repo: 'northwind/shoppingcart', fetchedAt: '', prs, openIssues, closing: {} }) as unknown as GithubRead;

  it('names what differs in each pull request and issue', () => {
    const before = read([pr(1), pr(2), pr(3)], [{ number: 9, title: 'Cupones', url: '' }]);
    const after = read([pr(1), pr(2, { checks: [], title: 'Otro' }), pr(4)], [{ number: 9, title: 'Cupones', url: '' }]);

    expect(repoDiff(before, after)).toEqual(['pull request #2: checks, title', 'pull request #3 ya no está abierto', 'pull request #4 nuevo']);
  });

  it('names what differs in a page', () => {
    const page = (state: string) => ({ fetchedAt: state, issue: { number: 4, state, comments: [] } }) as unknown as ItemDetail;

    expect([detailDiff(page('OPEN'), page('CLOSED')), detailDiff(page('OPEN'), page('OPEN'))]).toEqual([['issue: state'], []]);
  });

  it('says nothing when both agree', () => {
    sayMissed('northwind/shoppingcart', []);
    sayMissed('northwind/shoppingcart', ['issue #4 nuevo']);

    expect(info).toHaveBeenCalledOnce();
  });
});
