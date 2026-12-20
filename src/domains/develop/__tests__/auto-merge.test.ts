import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AutoMergeCandidate } from '../auto-merge.js';

vi.mock('@platform/config/config.js', () => ({ config: { githubLogin: 'ronin' } }));
const repo = vi.hoisted(() => ({ productRepo: 'acme/app', autoMerge: false as boolean | undefined, mergeAsAdmin: undefined as boolean | undefined }));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => repo }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => ({}) }));
const publishQuietly = vi.fn();
vi.mock('@platform/events/bus.js', () => ({ publishQuietly: (...args: unknown[]) => publishQuietly(...args) }));

// The model's auto-merge (#970): the PRs with it on, by number.
const on = new Set<number>();
const setAutoMergeFlag = vi.fn(async (_db: unknown, _repo: string, pr: number, flag: boolean, _by: string | null) => {
  if (flag) on.add(pr);
  else on.delete(pr);
});
const importAutoMerge = vi.fn(async (_db: unknown, _repo: string, prs: number[]) => {
  for (const pr of prs) on.add(pr);
});
vi.mock('@domains/model/pr-flags.js', () => ({
  autoMergePrs: async () => new Set(on),
  setAutoMergeFlag: (...args: [unknown, string, number, boolean, string | null]) => setAutoMergeFlag(...args),
  importAutoMerge: (...args: [unknown, string, number[]]) => importAutoMerge(...args),
}));

// The open PRs, as the code integration lists them (repo-code.ts, tested
// with the fake on its own); their labels, only for the import from GitHub.
const openPrs = vi.fn();
const mergeApprovedPr = vi.fn();
const commentOnPr = vi.fn();
const addReaction = vi.fn();
vi.mock('@domains/model/repo-code.js', () => ({
  openPrs: (...args: unknown[]) => openPrs(...args),
  mergeApprovedPr: (...args: unknown[]) => mergeApprovedPr(...args),
  commentOnPr: (n: number, body: string) => commentOnPr(n, body),
}));
// The labels, read once with the GitHub connection (legacy-labels.ts).
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => ({ code: {} }) }));
vi.mock('@platform/integrations/github/legacy-labels.js', () => ({
  githubClientOf: () => ({}),
  openPullsWithLabels: async () =>
    ((await openPrs()) as Array<{ status: { number: number }; labels?: string[] }>).map((c) => ({ number: c.status.number, labels: c.labels ?? [] })),
}));

let defaulted: number[] | undefined;
const setAutoMergeDefaulted = vi.fn(async (prs: number[]) => {
  defaulted = prs;
});
let internalReviewed: Record<string, string> = {};
let ownApprovals: Record<string, { sha: string; by: string; at: string }> = {};
const forgetOwnApproval = vi.fn(async (_n: number) => {});
let internalSeeded = true;
let imported = true;
const markLabelsImported = vi.fn(async () => {
  imported = true;
});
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
  labelsImported: async () => imported,
  markLabelsImported: () => markLabelsImported(),
  forgetOwnApproval: (n: number) => forgetOwnApproval(n),
  approvedHere: (approvals: Record<string, { sha: string }>, pr: { number: number; headRefOid?: string }) =>
    Boolean(pr.headRefOid) && approvals[pr.number]?.sha === pr.headRefOid,
}));

// Done-ness lives in the local state now (processed-comments.ts, tested on
// its own); here it's still read off the 👀, as these tests set it up.
vi.mock('@platform/state/processed-comments.js', () => ({
  markProcessed: (c: { id: number; kind: string }) => addReaction(c.id, c.kind, 'eyes'),
}));

const { setAutoMerge, autoMergeBlockers, autoMergeNewSlicePrs, sweepAutoMerge, sweepOwnApproved } = await import('../auto-merge.js');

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

// `autoMerge`: on in the model (by default); `labels`: what GitHub shows, read only to import them once.
function candidate(overrides: Overrides = {}, extra: { conflicting?: boolean; autoMerge?: boolean; labels?: string[] } = {}) {
  const number = overrides.number ?? 10;
  if (extra.autoMerge ?? true) on.add(number);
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
    labels: extra.labels ?? [],
  } as Parameters<typeof autoMergeBlockers>[0] & { labels: string[] };
}

beforeEach(() => {
  vi.clearAllMocks();
  internalReviewed = {};
  ownApprovals = {};
  repo.mergeAsAdmin = undefined;
  internalSeeded = true;
  imported = true;
  on.clear();
  mergeApprovedPr.mockResolvedValue(undefined);
  commentOnPr.mockResolvedValue(undefined);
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

  // #1040: a work delegated on another branch merges only into the main one.
  it("waits for the base of ronin's PR to land on the main branch", () => {
    const pr = candidate({ number: 12, headRefName: 'ronin/app-131/slice-1', headRefOid: 'h', baseRefName: 'ronin/app-123-total' });
    expect(autoMergeBlockers(pr, none, { 12: 'h' }, {}, {}, 'main').waits).toEqual(['que `ronin/app-123-total` llegue a `main`']);
    expect(autoMergeBlockers(candidate({ number: 13, baseRefName: 'release/2026-12' }), none, {}, {}, {}, 'main').waits).toEqual([]);
  });

  it('turns off on a conflict', () => {
    expect(autoMergeBlockers(candidate({}, { conflicting: true }), none).disable).toBe('tiene conflictos con `main`');
  });

  // #1231: off, it stayed off once ronin resolved the conflicts.
  it("keeps it on in a slice PR of ronin's with conflicts, waiting for them", () => {
    // Arrange
    const slice = candidate({ number: 21, headRefName: 'ronin/5/slice-2', headRefOid: 'h' }, { conflicting: true });

    // Act
    const blockers = autoMergeBlockers(slice, none, { 21: 'h' });

    // Assert
    expect(blockers.disable).toBeUndefined();
    expect(blockers.waits).toEqual(['que se resuelvan los conflictos con `main`']);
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
  it('merges a PR with auto-merge on that is ready and says so on the PR', async () => {
    openPrs.mockResolvedValue([candidate({ number: 10 }), candidate({ number: 12 }, { autoMerge: false })]);

    await sweepAutoMerge();

    expect(mergeApprovedPr).toHaveBeenCalledTimes(1);
    expect(mergeApprovedPr).toHaveBeenCalledWith(10);
    // The dashboard hears of it at once (#1171).
    expect(publishQuietly).toHaveBeenCalledWith({}, expect.objectContaining({ type: 'github', numbers: [10], merged: true }));
    expect(commentOnPr).toHaveBeenCalledWith(10, expect.stringContaining('Mergeado por auto-merge'));
  });

  it('merges a PR approved in ronin with its approval, as admin when the repo says so, and forgets it (#658)', async () => {
    ownApprovals = { 10: { sha: 'head10', by: 'ana-dev', at: '' } };
    repo.mergeAsAdmin = true;
    openPrs.mockResolvedValue([candidate({ number: 10, reviewDecision: 'REVIEW_REQUIRED' })]);

    await sweepAutoMerge();

    expect(mergeApprovedPr).toHaveBeenCalledWith(10, { here: ownApprovals[10], admin: true });
    expect(forgetOwnApproval).toHaveBeenCalledWith(10);
  });

  it('merges a slice PR once its internal review is done for the head', async () => {
    openPrs.mockResolvedValue([candidate({ number: 30, headRefName: 'ronin/5/slice-1', headRefOid: 'h30' })]);

    await sweepAutoMerge();
    expect(mergeApprovedPr).not.toHaveBeenCalled();

    internalReviewed = { 30: 'h30' };
    await sweepAutoMerge();
    expect(mergeApprovedPr).toHaveBeenCalledWith(30);
  });

  it('the first time, merges the slice PRs that were already open without their internal review', async () => {
    internalSeeded = false;
    openPrs.mockResolvedValue([candidate({ number: 31, headRefName: 'ronin/6/slice-1', headRefOid: 'h31' }), candidate({ number: 32 })]);

    await sweepAutoMerge();

    expect(seedInternalReviews).toHaveBeenCalledWith([expect.objectContaining({ number: 31, headRefOid: 'h31' })]);
    expect(mergeApprovedPr).toHaveBeenCalledWith(31);
  });

  it('only waits, silently, while something is missing', async () => {
    openPrs.mockResolvedValue([candidate({ checksPending: true })]);

    await sweepAutoMerge();

    expect(mergeApprovedPr).not.toHaveBeenCalled();
    expect(commentOnPr).not.toHaveBeenCalled();
    expect(on.has(10)).toBe(true);
  });

  it('turns it off and tells the PR on a conflict', async () => {
    openPrs.mockResolvedValue([candidate({}, { conflicting: true })]);

    await sweepAutoMerge();

    expect(mergeApprovedPr).not.toHaveBeenCalled();
    expect(on.has(10)).toBe(false);
    expect(commentOnPr).toHaveBeenCalledWith(10, expect.stringContaining('Desactivé el auto-merge de este pull request: tiene conflictos'));
  });

  it('turns it off when the merge fails, so it is not retried every tick', async () => {
    openPrs.mockResolvedValue([candidate()]);
    mergeApprovedPr.mockRejectedValue(new Error('Base branch was modified\nmore'));

    await sweepAutoMerge();

    expect(on.has(10)).toBe(false);
    expect(commentOnPr).toHaveBeenCalledWith(10, expect.stringContaining('el merge falló (Base branch was modified)'));
  });

  it('merges nothing while no PR has it on, whatever its labels say', async () => {
    openPrs.mockResolvedValue([candidate({}, { autoMerge: false, labels: ['ronin:auto-merge'] })]);

    await sweepAutoMerge();

    expect(mergeApprovedPr).not.toHaveBeenCalled();
  });

  // #970: the label was the state; the first sweep after the update brings it into the model, once.
  it('brings the labels into the model the first time, and never reads them again', async () => {
    // Arrange
    imported = false;
    openPrs.mockResolvedValue([candidate({ number: 10 }, { autoMerge: false, labels: ['ronin:auto-merge'] }), candidate({ number: 11 }, { autoMerge: false })]);

    // Act
    await sweepAutoMerge();
    on.delete(10);
    await sweepAutoMerge();

    // Assert
    expect(importAutoMerge).toHaveBeenCalledOnce();
    expect(importAutoMerge).toHaveBeenCalledWith(expect.anything(), 'acme/app', [10]);
    expect(markLabelsImported).toHaveBeenCalledOnce();
    expect(mergeApprovedPr.mock.calls).toEqual([[10]]);
  });
});

describe('setAutoMerge', () => {
  it('turns it on and says what is still missing', async () => {
    openPrs.mockResolvedValue([candidate({ reviewDecision: 'REVIEW_REQUIRED' })]);

    const { reply, refused } = await setAutoMerge(10, 'on', 'ana-dev');

    expect(setAutoMergeFlag).toHaveBeenCalledWith(expect.anything(), 'acme/app', 10, true, 'ana-dev');
    expect(reply).toContain('Falta: una aprobación.');
    expect(reply).toContain('desactívalo desde el tablero');
    expect(refused).toBe(false);
  });

  it('does not turn it on for a PR that already conflicts', async () => {
    openPrs.mockResolvedValue([candidate({}, { conflicting: true })]);

    const { reply, refused } = await setAutoMerge(10, 'on');

    expect(setAutoMergeFlag).not.toHaveBeenCalled();
    expect(reply).toContain('No activé el auto-merge: este pull request tiene conflictos');
    expect(refused).toBe(true);
  });

  it('turns it off in the model', async () => {
    on.add(10);

    const { reply } = await setAutoMerge(10, 'off');

    expect(on.has(10)).toBe(false);
    expect(reply).toContain('Auto-merge desactivado');
  });

  it('turns it on in the model, without a label on GitHub (#970)', async () => {
    openPrs.mockResolvedValue([candidate({}, { autoMerge: false })]);

    const { refused } = await setAutoMerge(10, 'on', 'ana-dev');

    expect(on.has(10)).toBe(true);
    expect(refused).toBe(false);
  });
});

describe('autoMergeNewSlicePrs', () => {
  const slice = (number: number, extra: { conflicting?: boolean } = {}) =>
    candidate(
      { number, headRefName: `ronin/50/slice-${number}`, reviewDecision: 'REVIEW_REQUIRED' },
      { autoMerge: false, ...extra },
    ) as unknown as AutoMergeCandidate;

  beforeEach(() => {
    defaulted = [];
  });

  it("turns it on for a slice PR it hasn't seen, and only slice PRs", async () => {
    // Arrange
    const prs = [
      slice(3),
      candidate({ number: 4, headRefName: 'ronin/50/spec' }, { autoMerge: false }),
      candidate({ number: 5, headRefName: 'ronin/exploration/2026-10-12' }, { autoMerge: false }),
      candidate({ number: 6 }, { autoMerge: false }),
    ] as unknown as AutoMergeCandidate[];
    const turnedOn = new Set<number>();

    // Act
    await autoMergeNewSlicePrs(prs, turnedOn);

    // Assert
    expect(setAutoMergeFlag.mock.calls).toEqual([[expect.anything(), 'acme/app', 3, true, null]]);
    expect([...turnedOn]).toEqual([3]);
    expect(defaulted).toEqual([3]);
  });

  it('never turns it back on for a PR that already had it once (turning it off sticks)', async () => {
    defaulted = [3];

    await autoMergeNewSlicePrs([slice(3)], new Set());

    expect(setAutoMergeFlag).not.toHaveBeenCalled();
    expect(setAutoMergeDefaulted).not.toHaveBeenCalled();
  });

  it('the first run only records the PRs already open', async () => {
    defaulted = undefined;

    await autoMergeNewSlicePrs([slice(3), slice(4)], new Set());

    expect(setAutoMergeFlag).not.toHaveBeenCalled();
    expect(defaulted).toEqual([3, 4]);
  });

  it("records a conflicting PR without turning it on, and drops the ones that aren't open", async () => {
    defaulted = [1, 2];

    await autoMergeNewSlicePrs([slice(2), slice(3, { conflicting: true })], new Set());

    expect(setAutoMergeFlag).not.toHaveBeenCalled();
    expect(defaulted).toEqual([2, 3]);
  });

  it('tries again next tick when the model write fails', async () => {
    setAutoMergeFlag.mockRejectedValueOnce(new Error('boom'));

    await autoMergeNewSlicePrs([slice(3), slice(4)], new Set());

    expect(defaulted).toEqual([4]);
    expect(on.has(4)).toBe(true);
  });

  it("sweepAutoMerge turns it on for new slice PRs unless the repo's autoMerge is false", async () => {
    openPrs.mockResolvedValue([slice(3)]);

    await sweepAutoMerge();
    expect(setAutoMergeFlag).not.toHaveBeenCalled();
    repo.autoMerge = undefined;
    try {
      await sweepAutoMerge();
    } finally {
      repo.autoMerge = false;
    }

    expect(setAutoMergeFlag).toHaveBeenCalledWith(expect.anything(), 'acme/app', 3, true, null);
    // On, it waits for its approval like any other.
    expect(mergeApprovedPr).not.toHaveBeenCalled();
  });
});

describe('sweepOwnApproved (#658)', () => {
  it('asks GitHub nothing while nothing is approved in ronin', async () => {
    await sweepOwnApproved();

    expect(openPrs).not.toHaveBeenCalled();
  });

  it('merges only what was approved in ronin, ready on its head, never one with auto-merge on, and forgets the approval of one closed', async () => {
    ownApprovals = { 10: { sha: 'head10', by: 'ana-dev', at: '' }, 11: { sha: 'old', by: 'ana-dev', at: '' }, 99: { sha: 'x', by: 'ana-dev', at: '' } };
    openPrs.mockResolvedValue([
      candidate({ number: 10, reviewDecision: 'REVIEW_REQUIRED' }, { autoMerge: false }),
      candidate({ number: 11, reviewDecision: 'REVIEW_REQUIRED' }),
      candidate({ number: 12 }),
    ]);

    await sweepOwnApproved();

    expect(mergeApprovedPr.mock.calls).toEqual([[10, { here: ownApprovals[10], admin: false }]]);
    expect(forgetOwnApproval.mock.calls).toEqual([[99], [10]]);
  });
});
