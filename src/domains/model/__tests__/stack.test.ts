import { describe, it, expect } from 'vitest';
import type { PullRequestStatus } from '@platform/github/github.js';
import { branchIdOf, sliceBranch, sliceIndexFromBranch, toStackedPrs, pickBottomPr, baseBranchFor, prsForIssue, workBranchOf } from '../stack.js';

describe('workBranchOf', () => {
  it('says whose a slice branch is, on any tracker, and nothing of another branch (#501, B6a)', () => {
    expect([workBranchOf('ronin/350/slice-1'), workBranchOf('ronin/eng-12/slice-2'), workBranchOf('ronin/eng-12/plan'), workBranchOf('feature/x')]).toEqual([
      '350',
      'eng-12',
      null,
      null,
    ]);
  });
});

describe('sliceBranch / sliceIndexFromBranch', () => {
  it('round-trips a slice index through a branch name', () => {
    expect(sliceBranch(228, 0)).toBe('ronin/228/slice-1');
    expect(sliceIndexFromBranch('ronin/228/slice-1')).toBe(0);
  });

  it('returns null for a branch that does not match the slice pattern', () => {
    expect(sliceIndexFromBranch('ronin/228/plan')).toBeNull();
  });
});

function pr(headRefName: string, overrides: Partial<PullRequestStatus> = {}): PullRequestStatus {
  return {
    number: 1,
    state: 'OPEN',
    reviewDecision: '',
    checksPassing: true,
    checksPending: false,
    mergeable: true,
    headRefName,
    headRefOid: 'abc123',
    baseRefName: 'main',
    isDraft: false,
    body: '',
    ...overrides,
  };
}

// #501, plan B, B1: a work's branches are named after its key.
describe('branchIdOf', () => {
  it("is a GitHub issue's number, as always, and another tracker's key in lowercase", () => {
    const ids = [branchIdOf('northwind/tienda#552'), branchIdOf('ENG-12'), branchIdOf('APP-482')];

    expect(ids).toEqual(['552', 'eng-12', 'app-482']);
  });

  it("names a tracker's work branches with it, and reads its slices back", () => {
    const branch = sliceBranch(branchIdOf('ENG-12'), 1);
    const pr = (headRefName: string) => ({ headRefName }) as PullRequestStatus;

    expect(branch).toBe('ronin/eng-12/slice-2');
    expect(sliceIndexFromBranch(branch)).toBe(1);
    expect(prsForIssue([pr(branch), pr('ronin/eng-13/slice-1'), pr('ronin/12/slice-1')], 'eng-12').map((p) => p.headRefName)).toEqual([branch]);
  });
});

describe('toStackedPrs', () => {
  it('sorts by slice index and drops non-slice branches', () => {
    const prs = [pr('ronin/228/slice-2', { number: 230 }), pr('ronin/228/slice-1', { number: 229 }), pr('ronin/228/plan', { number: 1 })];
    expect(toStackedPrs(prs).map((p) => [p.sliceIndex, p.number])).toEqual([
      [0, 229],
      [1, 230],
    ]);
  });
});

describe('pickBottomPr', () => {
  it('returns the lowest slice index even if a higher one is approved first', () => {
    const stack = toStackedPrs([
      pr('ronin/228/slice-2', { number: 230, reviewDecision: 'APPROVED' }),
      pr('ronin/228/slice-1', { number: 229, reviewDecision: '' }),
    ]);
    expect(pickBottomPr(stack)?.number).toBe(229);
  });

  it('returns null for an empty stack', () => {
    expect(pickBottomPr([])).toBeNull();
  });
});

describe('prsForIssue', () => {
  it('keeps only PRs whose branch belongs to the given issue', () => {
    const prs = [pr('ronin/228/slice-1', { number: 229 }), pr('ronin/229/slice-1', { number: 300 })];
    expect(prsForIssue(prs, 228).map((p) => p.number)).toEqual([229]);
  });

  it('does not match another issue whose number is a prefix (228 vs. 2280)', () => {
    const prs = [pr('ronin/2280/slice-1', { number: 300 })];
    expect(prsForIssue(prs, 228)).toEqual([]);
  });
});

describe('baseBranchFor', () => {
  it('uses the root base ref for the first slice', () => {
    expect(baseBranchFor(0, 228, 'origin/main')).toBe('origin/main');
  });

  it('chains onto the previous slice branch otherwise', () => {
    expect(baseBranchFor(2, 228, 'origin/main')).toBe('ronin/228/slice-2');
  });
});

// #991: a branch the repository's rules renamed is read by ronin's name for it.
describe('a renamed branch', () => {
  it('belongs to its work and its slice', async () => {
    const { setBranchNames, clearBranchNames } = await import('@platform/git/branch-names.js');
    const { withActiveRepo } = await import('@platform/agents/repo-context.js');
    setBranchNames('northwind/shoppingcart', { 'ronin/eng-12/slice-2': 'feat/eng-12-boton-de-descarga' });
    const status = { number: 9, headRefName: 'feat/eng-12-boton-de-descarga' } as PullRequestStatus;

    const read = await withActiveRepo({ productRepo: 'northwind/shoppingcart', productRepoPath: '/tmp' }, async () => ({
      work: workBranchOf(status.headRefName),
      slice: sliceIndexFromBranch(status.headRefName),
      mine: prsForIssue([status], 'eng-12').map((pr) => pr.number),
    }));

    expect(read).toEqual({ work: 'eng-12', slice: 1, mine: [9] });
    expect(workBranchOf(status.headRefName)).toBeNull();
    clearBranchNames();
  });
});
