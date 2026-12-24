import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveEvent } from '@platform/events/bus.js';
import type { GithubRead } from '../github.js';
import type { ItemDetail } from '../types.js';

// What a person does is shown before the integration answers, and taken
// back if it refuses (#1293).
const told = vi.hoisted(() => [] as LiveEvent[]);
vi.mock('@platform/events/bus.js', () => ({ publishQuietly: (_db: unknown, event: LiveEvent) => void told.push(event) }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => ({}) }));
const REPO = 'northwind/shoppingcart';
const kept = vi.hoisted(() => ({ gh: {} as unknown, detail: {} as unknown }));
const patching = (key: 'gh' | 'detail') => (change: (value: never) => unknown) => {
  const before = kept[key];
  kept[key] = change(before as never);
  return () => void (kept[key] = before);
};
vi.mock('../github.js', () => ({ patchGithub: (_repo: string, change: (gh: never) => unknown) => patching('gh')(change) }));
vi.mock('../detail.js', async () => ({
  addReviewDecision: (pr: object, author: string, state: string) => ({ ...pr, reviewDecision: state, decisions: [{ author, state }] }),
  patchDetails: (_repo: string, _n: number, change: (detail: never) => unknown) => patching('detail')(change),
}));

const { optimistically } = await import('../optimistic.js');

const gh = () => kept.gh as GithubRead;
const detail = () => kept.detail as ItemDetail;

beforeEach(() => {
  told.length = 0;
  kept.gh = { repo: REPO, fetchedAt: '', openIssues: [{ number: 4, title: 'El total', url: '' }], prs: [{ number: 12, reviewDecision: '' }], closing: {} };
  kept.detail = { fetchedAt: '', issue: { number: 4, state: 'OPEN' }, pr: { number: 12, state: 'OPEN' } };
});

describe('what a person does, shown at once', () => {
  it('has the pull request merged while GitHub is still answering, and tells whoever looks', async () => {
    // Arrange
    let during: unknown;

    // Act
    const done = await optimistically(REPO, { by: 'ana', pr: { number: 12, as: 'merged' } }, async () => {
      during = [detail().pr?.state, gh().prs.length, gh().closed];
      return 'ok';
    });

    // Assert
    expect(done).toBe('ok');
    expect(during).toEqual(['MERGED', 0, { 12: 'merged' }]);
    expect(told).toEqual([{ type: 'page', repo: REPO, list: true }]);
  });

  it('puts back what there was when GitHub refuses, and says why', async () => {
    // Act
    const refused = optimistically(REPO, { by: 'ana', pr: { number: 12, as: 'closed' }, issue: { number: 4, as: 'not_planned' } }, async () => {
      expect([detail().issue?.state, detail().issue?.stateReason, gh().openIssues]).toEqual(['CLOSED', 'NOT_PLANNED', []]);
      throw new Error('faltan checks');
    });

    // Assert
    await expect(refused).rejects.toThrow('faltan checks');
    expect([detail().pr?.state, detail().issue?.state, gh().openIssues.length, gh().prs.length]).toEqual(['OPEN', 'OPEN', 1, 1]);
    expect(told).toHaveLength(2);
  });

  it('shows a draft in the list and on its page (#1198)', async () => {
    await optimistically(REPO, { by: 'ana', pr: { number: 12, as: 'draft' } }, async () => undefined);

    expect(gh().prs[0].isDraft).toBe(true);
    expect(detail().pr?.isDraft).toBe(true);
  });

  it('shows a review where it was given', async () => {
    await optimistically(REPO, { by: 'ana', pr: { number: 12, as: 'approved' } }, async () => undefined);

    expect(gh().prs[0].reviewDecision).toBe('APPROVED');
    expect(detail().pr?.decisions).toEqual([{ author: 'ana', state: 'APPROVED' }]);
  });

  it('shows nothing of what changes no state', async () => {
    await optimistically(REPO, null, async () => undefined);

    expect(told).toEqual([]);
  });
});
