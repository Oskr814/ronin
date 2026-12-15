import { describe, expect, it, vi } from 'vitest';
import type { PullRequestStatus } from '@domains/model/types.js';
import type { WorkBase } from '@domains/model/work-base.js';

vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart', worktreeBaseRef: 'origin/main' }) }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));

const { followWorkBase } = await import('../base-landing.js');
type Deps = NonNullable<Parameters<typeof followWorkBase>[3]>;

// A work delegated on another change's branch (#1040): what the tick does
// with it each pass, before the planner.

const pr = (number: number, base: string, head = `ronin/app-131-${number}`): PullRequestStatus => ({
  number,
  state: 'OPEN',
  reviewDecision: '',
  checksPassing: true,
  checksPending: false,
  mergeable: true,
  headRefName: head,
  headRefOid: `sha-${number}`,
  baseRefName: base,
  isDraft: false,
  body: '',
});

function deps(base: WorkBase | null, landed: Awaited<ReturnType<Deps['landed']>>, fork: string | null = 'f1') {
  const state = { base };
  const d = {
    base: vi.fn(async () => state.base),
    setBase: vi.fn(async (_target: unknown, next: WorkBase | null) => void (state.base = next)),
    landed: vi.fn(async () => landed),
    forkOf: vi.fn(async () => fork),
    retarget: vi.fn(async () => {}),
    rebase: vi.fn(),
  } satisfies Deps;

  return { d, state };
}

describe('followWorkBase', () => {
  it('does nothing for a work delegated on the main branch', async () => {
    const { d } = deps(null, null);
    const prs = [pr(218, 'main')];

    const after = await followWorkBase(131, 'APP-131', prs, d);

    expect(after).toBe(prs);
    expect(d.landed).not.toHaveBeenCalled();
  });

  it('notes where its change left the base while that one is still in review', async () => {
    const { d, state } = deps({ branch: 'ronin/app-123-total' }, null, 'abc123');

    const after = await followWorkBase(131, 'APP-131', [pr(218, 'ronin/app-123-total')], d);

    expect(d.forkOf).toHaveBeenCalledWith('ronin/app-131-218', 'ronin/app-123-total');
    expect(state.base).toEqual({ branch: 'ronin/app-123-total', fork: 'abc123' });
    expect(after[0].baseRefName).toBe('ronin/app-123-total');
    expect(d.retarget).not.toHaveBeenCalled();
  });

  it('writes nothing when the fork did not move', async () => {
    const { d } = deps({ branch: 'dep', fork: 'abc123' }, null, 'abc123');

    await followWorkBase(131, 'APP-131', [pr(218, 'dep')], d);

    expect(d.setBase).not.toHaveBeenCalled();
  });

  it('once the base landed, moves its change to the main branch, rebases it from the fork and forgets the base', async () => {
    const { d, state } = deps({ branch: 'dep', fork: 'abc123' }, 'merged');

    const after = await followWorkBase(131, 'APP-131', [pr(218, 'dep')], d);

    expect(d.retarget).toHaveBeenCalledWith(218, 'main');
    expect(d.rebase).toHaveBeenCalledWith(218, { branch: 'dep', fork: 'abc123' });
    expect(state.base).toBeNull();
    expect(after[0].baseRefName).toBe('main');
  });

  it('rebases a change the host already moved to the main branch when the base was deleted', async () => {
    const { d, state } = deps({ branch: 'dep', fork: 'abc123' }, 'gone');

    await followWorkBase(131, 'APP-131', [pr(218, 'main')], d);

    expect(d.retarget).not.toHaveBeenCalled();
    expect(d.rebase).toHaveBeenCalledWith(218, { branch: 'dep', fork: 'abc123' });
    expect(state.base).toBeNull();
  });

  it('forgets a base that landed before the work opened its change', async () => {
    const { d, state } = deps({ branch: 'dep' }, 'in-root');

    await followWorkBase(131, 'APP-131', [], d);

    expect(d.rebase).not.toHaveBeenCalled();
    expect(state.base).toBeNull();
  });
});
