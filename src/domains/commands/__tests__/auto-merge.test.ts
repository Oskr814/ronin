import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AutoMergeCandidate } from '@platform/github/github.js';

vi.mock('@platform/config/config.js', () => ({ config: { githubLogin: 'ronin' }, LABEL_AUTO_MERGE: 'ronin:auto-merge' }));
const repo = vi.hoisted(() => ({ productRepo: 'acme/app', autoMerge: false as boolean | undefined, mergeAsAdmin: undefined as boolean | undefined }));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => repo }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));

const listOpenPrsForAutoMerge = vi.fn();
const mergePullRequest = vi.fn();
const commentOnSpecPr = vi.fn();
const addIssueLabel = vi.fn();
const removeIssueLabel = vi.fn();
const replyToComment = vi.fn();
const addReaction = vi.fn();
vi.mock('@platform/github/github.js', () => ({
  listOpenPrsForAutoMerge: (...args: unknown[]) => listOpenPrsForAutoMerge(...args),
  mergePullRequest: (...args: unknown[]) => mergePullRequest(...args),
  commentOnSpecPr: (...args: unknown[]) => commentOnSpecPr(...args),
  addIssueLabel: (...args: unknown[]) => addIssueLabel(...args),
  removeIssueLabel: (...args: unknown[]) => removeIssueLabel(...args),
  replyToComment: (...args: unknown[]) => replyToComment(...args),
  addReaction: (...args: unknown[]) => addReaction(...args),
}));

let defaulted: number[] | undefined;
const setAutoMergeDefaulted = vi.fn(async (prs: number[]) => {
  defaulted = prs;
});
let internalReviewed: Record<string, string> = {};
let ownApprovals: Record<string, { sha: string; by: string; at: string }> = {};
const forgetOwnApproval = vi.fn(async (_n: number) => {});
let internalSeeded = true;
const seedInternalReviews = vi.fn(async (open: Array<{ number: number; headRefOid: string }>) => {
  for (const pr of open) internalReviewed[pr.number] ??= pr.headRefOid;
  internalSeeded = true;
});
vi.mock('@platform/state/local-state.js', () => ({
  getInternalReviews: async () => ({ reviewed: internalReviewed, failed: {}, seeded: internalSeeded }),
  seedInternalReviews: (open: Array<{ number: number; headRefOid: string }>) => seedInternalReviews(open),
  getAutoMergeDefaulted: async () => defaulted,
  setAutoMergeDefaulted: (prs: number[]) => setAutoMergeDefaulted(prs),
  getOwnApprovals: async () => ownApprovals,
  forgetOwnApproval: (n: number) => forgetOwnApproval(n),
  approvedHere: (approvals: Record<string, { sha: string }>, pr: { number: number; headRefOid?: string }) =>
    Boolean(pr.headRefOid) && approvals[pr.number]?.sha === pr.headRefOid,
}));

// Done-ness lives in the local state now (processed-comments.ts, tested on
// its own); here it's still read off the 👀, as these tests set it up.
vi.mock('@platform/state/processed-comments.js', () => ({
  markProcessed: (c: { id: number; kind: string }) => addReaction(c.id, c.kind, 'eyes'),
}));

const { applyAutoMergeCommand, autoMergeBlockers, labelNewSlicePrs, sweepAutoMerge, sweepOwnApproved } = await import('../auto-merge.js');

type Overrides = Partial<{
  number: number;
  isDraft: boolean;
  reviewDecision: string;
  checksPassing: boolean;
  checksPending: boolean;
  mergeable: boolean;
  headRefName: string;
  headRefOid: string;
  baseRefName: string;
  body: string;
}>;

function candidate(overrides: Overrides = {}, extra: { conflicting?: boolean; labels?: string[] } = {}) {
  const number = overrides.number ?? 10;
  return {
    status: {
      number,
      state: 'OPEN',
      reviewDecision: 'APPROVED',
      checksPassing: true,
      checksPending: false,
      mergeable: true,
      headRefName: `feat/${number}`,
      headRefOid: `head${number}`,
      baseRefName: 'main',
      isDraft: false,
      body: '',
      ...overrides,
    },
    conflicting: extra.conflicting ?? false,
    labels: extra.labels ?? ['ronin:auto-merge'],
  } as Parameters<typeof autoMergeBlockers>[0] & { labels: string[] };
}

beforeEach(() => {
  vi.clearAllMocks();
  internalReviewed = {};
  ownApprovals = {};
  repo.mergeAsAdmin = undefined;
  internalSeeded = true;
  mergePullRequest.mockResolvedValue(undefined);
  commentOnSpecPr.mockResolvedValue(undefined);
  addIssueLabel.mockResolvedValue(undefined);
  removeIssueLabel.mockResolvedValue(undefined);
  replyToComment.mockResolvedValue(undefined);
  addReaction.mockResolvedValue(undefined);
});

describe('autoMergeBlockers', () => {
  const none = new Map<string, number>();

  it('lets an approved, green, mergeable PR through', () => {
    expect(autoMergeBlockers(candidate(), none)).toEqual({ waits: [] });
  });

  it('waits for the approval, the checks and the draft', () => {
    expect(autoMergeBlockers(candidate({ reviewDecision: 'REVIEW_REQUIRED', checksPending: true, checksPassing: false, isDraft: true }), none).waits).toEqual([
      'que deje de ser draft',
      'una aprobación',
      'que terminen los checks',
    ]);
    expect(autoMergeBlockers(candidate({ reviewDecision: 'CHANGES_REQUESTED', checksPassing: false }), none).waits).toEqual([
      'que se resuelvan los cambios pedidos y lo aprueben',
      'que pasen los checks que están fallando',
    ]);
    expect(autoMergeBlockers(candidate({ mergeable: false }), none).waits).toEqual(['que GitHub lo dé por mergeable']);
  });

  it('waits for the PR below it in a stack', () => {
    const pr = candidate({ number: 11, baseRefName: 'ronin/5/slice-1' });
    expect(autoMergeBlockers(pr, new Map([['ronin/5/slice-1', 10]])).waits).toEqual(['que se mergee #10, que está abajo en el stack']);
  });

  it('turns off on a conflict', () => {
    expect(autoMergeBlockers(candidate({}, { conflicting: true }), none).disable).toBe('tiene conflictos con `main`');
  });

  // #194: a slice PR of ronin's waits for its internal review on the head,
  // and for the questions it left in the description.
  it("waits for the internal review of a slice PR's head", () => {
    const slice = candidate({ number: 20, headRefName: 'ronin/5/slice-1', headRefOid: 'h2' });
    expect(autoMergeBlockers(slice, none).waits).toEqual(['la review interna de ronin']);
    expect(autoMergeBlockers(slice, none, { 20: 'h1' }).waits).toEqual(['la review interna de ronin']);
    expect(autoMergeBlockers(slice, none, { 20: 'h2' }).waits).toEqual([]);
    // Failed on its head: the tablero says so, the merge doesn't wait (#491).
    expect(autoMergeBlockers(slice, none, {}, { 20: 'h2' }).waits).toEqual([]);
    expect(autoMergeBlockers(slice, none, {}, { 20: 'h1' }).waits).toEqual(['la review interna de ronin']);
    expect(autoMergeBlockers(candidate({ number: 21 }), none, {}).waits).toEqual([]);
  });

  it('counts an approval given in ronin while the PR is on its head (#658)', () => {
    const own = candidate({ number: 40, reviewDecision: 'REVIEW_REQUIRED', headRefOid: 'h2' });
    const approval = (sha: string) => ({ 40: { sha, by: 'ana-dev', at: '' } });

    const onHead = autoMergeBlockers(own, none, {}, {}, approval('h2')).waits;
    const pushedSince = autoMergeBlockers(own, none, {}, {}, approval('h1')).waits;
    const changesAsked = autoMergeBlockers(
      candidate({ number: 40, reviewDecision: 'CHANGES_REQUESTED', headRefOid: 'h2' }),
      none,
      {},
      {},
      approval('h2'),
    ).waits;

    expect(onHead).toEqual([]);
    expect(pushedSince).toEqual(['una aprobación']);
    expect(changesAsked).toEqual(['que se resuelvan los cambios pedidos y lo aprueben']);
  });

  it('waits while the description has questions for a person', () => {
    const body = '## Qué cambió\nAlgo.\n\n## Preguntas\n1. ¿El descuento aplica también a los envíos?\n\n## Fuera de alcance\nNada.';
    const slice = candidate({ number: 20, headRefName: 'ronin/5/slice-1', headRefOid: 'h2', body });
    expect(autoMergeBlockers(slice, none, { 20: 'h2' }).waits).toEqual(['que se respondan las preguntas de la descripción']);
  });
});

describe('sweepAutoMerge', () => {
  it('merges a labeled PR that is ready and says so on the PR', async () => {
    listOpenPrsForAutoMerge.mockResolvedValue([candidate({ number: 10 }), candidate({ number: 12 }, { labels: [] })]);

    await sweepAutoMerge();

    expect(mergePullRequest).toHaveBeenCalledTimes(1);
    expect(mergePullRequest).toHaveBeenCalledWith(10);
    expect(commentOnSpecPr).toHaveBeenCalledWith(10, expect.stringContaining('Mergeado por auto-merge'));
  });

  it('merges a PR approved in ronin with its approval, as admin when the repo says so, and forgets it (#658)', async () => {
    ownApprovals = { 10: { sha: 'head10', by: 'ana-dev', at: '' } };
    repo.mergeAsAdmin = true;
    listOpenPrsForAutoMerge.mockResolvedValue([candidate({ number: 10, reviewDecision: 'REVIEW_REQUIRED' })]);

    await sweepAutoMerge();

    expect(mergePullRequest).toHaveBeenCalledWith(10, { here: ownApprovals[10], admin: true });
    expect(forgetOwnApproval).toHaveBeenCalledWith(10);
  });

  it('merges a slice PR once its internal review is done for the head', async () => {
    listOpenPrsForAutoMerge.mockResolvedValue([candidate({ number: 30, headRefName: 'ronin/5/slice-1', headRefOid: 'h30' })]);

    await sweepAutoMerge();
    expect(mergePullRequest).not.toHaveBeenCalled();

    internalReviewed = { 30: 'h30' };
    await sweepAutoMerge();
    expect(mergePullRequest).toHaveBeenCalledWith(30);
  });

  it('the first time, merges the slice PRs that were already open without their internal review', async () => {
    internalSeeded = false;
    listOpenPrsForAutoMerge.mockResolvedValue([candidate({ number: 31, headRefName: 'ronin/6/slice-1', headRefOid: 'h31' }), candidate({ number: 32 })]);

    await sweepAutoMerge();

    expect(seedInternalReviews).toHaveBeenCalledWith([expect.objectContaining({ number: 31, headRefOid: 'h31' })]);
    expect(mergePullRequest).toHaveBeenCalledWith(31);
  });

  it('only waits, silently, while something is missing', async () => {
    listOpenPrsForAutoMerge.mockResolvedValue([candidate({ checksPending: true })]);

    await sweepAutoMerge();

    expect(mergePullRequest).not.toHaveBeenCalled();
    expect(commentOnSpecPr).not.toHaveBeenCalled();
    expect(removeIssueLabel).not.toHaveBeenCalled();
  });

  it('takes the label off and tells the PR on a conflict', async () => {
    listOpenPrsForAutoMerge.mockResolvedValue([candidate({}, { conflicting: true })]);

    await sweepAutoMerge();

    expect(mergePullRequest).not.toHaveBeenCalled();
    expect(removeIssueLabel).toHaveBeenCalledWith(10, 'ronin:auto-merge');
    expect(commentOnSpecPr).toHaveBeenCalledWith(10, expect.stringContaining('Desactivé el auto-merge de este pull request: tiene conflictos'));
  });

  it('takes the label off when the merge fails, so it is not retried every tick', async () => {
    listOpenPrsForAutoMerge.mockResolvedValue([candidate()]);
    mergePullRequest.mockRejectedValue(new Error('Base branch was modified\nmore'));

    await sweepAutoMerge();

    expect(removeIssueLabel).toHaveBeenCalledWith(10, 'ronin:auto-merge');
    expect(commentOnSpecPr).toHaveBeenCalledWith(10, expect.stringContaining('el merge falló (Base branch was modified)'));
  });

  it('reads nothing else when no PR has the label', async () => {
    listOpenPrsForAutoMerge.mockResolvedValue([candidate({}, { labels: [] })]);

    await sweepAutoMerge();

    expect(mergePullRequest).not.toHaveBeenCalled();
  });
});

describe('applyAutoMergeCommand', () => {
  const comment = { id: 5, kind: 'issue' as const };

  it('turns it on and says what is still missing', async () => {
    listOpenPrsForAutoMerge.mockResolvedValue([candidate({ reviewDecision: 'REVIEW_REQUIRED' })]);

    await applyAutoMergeCommand(10, comment, 'on');

    expect(addIssueLabel).toHaveBeenCalledWith(10, 'ronin:auto-merge');
    expect(replyToComment).toHaveBeenCalledWith(10, comment, expect.stringContaining('Falta: una aprobación.'));
    expect(replyToComment.mock.calls[0][2]).toContain('`@ronin /auto-merge off`');
    expect(addReaction).toHaveBeenCalledWith(5, 'issue', 'eyes');
  });

  it('does not turn it on for a PR that already conflicts', async () => {
    listOpenPrsForAutoMerge.mockResolvedValue([candidate({}, { conflicting: true })]);

    await applyAutoMergeCommand(10, comment, 'on');

    expect(addIssueLabel).not.toHaveBeenCalled();
    expect(replyToComment).toHaveBeenCalledWith(10, comment, expect.stringContaining('No activé el auto-merge: este pull request tiene conflictos'));
  });

  it('turns it off, even when the label was not there', async () => {
    removeIssueLabel.mockRejectedValue(new Error("'ronin:auto-merge' not found"));

    await applyAutoMergeCommand(10, comment, 'off');

    expect(replyToComment).toHaveBeenCalledWith(10, comment, expect.stringContaining('Auto-merge desactivado'));
    expect(addReaction).toHaveBeenCalledWith(5, 'issue', 'eyes');
  });

  it('leaves no 👀 when the reply failed, so the next tick retries', async () => {
    listOpenPrsForAutoMerge.mockResolvedValue([candidate()]);
    replyToComment.mockRejectedValue(new Error('gh down'));

    await expect(applyAutoMergeCommand(10, comment, 'on')).rejects.toThrow('gh down');
    expect(addReaction).not.toHaveBeenCalled();
  });
});

describe('labelNewSlicePrs', () => {
  const slice = (number: number, extra: { conflicting?: boolean; labels?: string[] } = {}) =>
    candidate(
      { number, headRefName: `ronin/50/slice-${number}`, reviewDecision: 'REVIEW_REQUIRED' },
      { labels: [], ...extra },
    ) as unknown as AutoMergeCandidate;

  beforeEach(() => {
    defaulted = [];
  });

  it("labels a slice PR it hasn't seen, and only slice PRs", async () => {
    const prs = [
      slice(3),
      candidate({ number: 4, headRefName: 'ronin/50/spec' }, { labels: [] }),
      candidate({ number: 5, headRefName: 'ronin/exploration/2026-10-12' }, { labels: [] }),
      candidate({ number: 6 }, { labels: [] }),
    ] as unknown as AutoMergeCandidate[];
    await labelNewSlicePrs(prs);
    expect(addIssueLabel).toHaveBeenCalledTimes(1);
    expect(addIssueLabel).toHaveBeenCalledWith(3, 'ronin:auto-merge');
    expect(prs[0].labels).toContain('ronin:auto-merge');
    expect(defaulted).toEqual([3]);
  });

  it('never puts it back on a PR that already had it once (taking it off sticks)', async () => {
    defaulted = [3];
    await labelNewSlicePrs([slice(3)]);
    expect(addIssueLabel).not.toHaveBeenCalled();
    expect(setAutoMergeDefaulted).not.toHaveBeenCalled();
  });

  it('the first run only records the PRs already open', async () => {
    defaulted = undefined;
    await labelNewSlicePrs([slice(3), slice(4)]);
    expect(addIssueLabel).not.toHaveBeenCalled();
    expect(defaulted).toEqual([3, 4]);
  });

  it("records a conflicting PR without labeling it, and drops the ones that aren't open", async () => {
    defaulted = [1, 2];
    await labelNewSlicePrs([slice(2), slice(3, { conflicting: true })]);
    expect(addIssueLabel).not.toHaveBeenCalled();
    expect(defaulted).toEqual([2, 3]);
  });

  it('tries again next tick when the label fails', async () => {
    addIssueLabel.mockRejectedValueOnce(new Error('boom'));
    await labelNewSlicePrs([slice(3), slice(4)]);
    expect(defaulted).toEqual([4]);
  });

  it("sweepAutoMerge labels new slice PRs unless the repo's autoMerge is false", async () => {
    listOpenPrsForAutoMerge.mockResolvedValue([slice(3)]);
    await sweepAutoMerge();
    expect(addIssueLabel).not.toHaveBeenCalled();
    repo.autoMerge = undefined;
    try {
      await sweepAutoMerge();
    } finally {
      repo.autoMerge = false;
    }
    expect(addIssueLabel).toHaveBeenCalledWith(3, 'ronin:auto-merge');
    // Labeled, it waits for its approval like any other.
    expect(mergePullRequest).not.toHaveBeenCalled();
  });
});

describe('sweepOwnApproved (#658)', () => {
  it('asks GitHub nothing while nothing is approved in ronin', async () => {
    await sweepOwnApproved();

    expect(listOpenPrsForAutoMerge).not.toHaveBeenCalled();
  });

  it("merges only what was approved in ronin, ready on its head, never the label's, and forgets the approval of one closed", async () => {
    ownApprovals = { 10: { sha: 'head10', by: 'ana-dev', at: '' }, 11: { sha: 'old', by: 'ana-dev', at: '' }, 99: { sha: 'x', by: 'ana-dev', at: '' } };
    listOpenPrsForAutoMerge.mockResolvedValue([
      candidate({ number: 10, reviewDecision: 'REVIEW_REQUIRED' }, { labels: [] }),
      candidate({ number: 11, reviewDecision: 'REVIEW_REQUIRED' }),
      candidate({ number: 12 }),
    ]);

    await sweepOwnApproved();

    expect(mergePullRequest.mock.calls).toEqual([[10, { here: ownApprovals[10], admin: false }]]);
    expect(forgetOwnApproval.mock.calls).toEqual([[99], [10]]);
  });
});
