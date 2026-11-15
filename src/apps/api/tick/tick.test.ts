import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { TrackingIssue } from '@platform/github/github.js';
import type { StackedPr } from '@domains/slices/stack.js';
import { HELP_FOOTER_MARKER } from '@domains/commands/help.js';

const existsSync = vi.fn();
vi.mock('node:fs', () => ({
  existsSync: (...args: unknown[]) => existsSync(...args),
}));

const readFile = vi.fn();
vi.mock('node:fs/promises', () => ({
  readFile: (...args: unknown[]) => readFile(...args),
}));

vi.mock('@platform/config/config.js', () => ({
  config: {
    e2eRetryLimit: 2,
    e2eAttemptHardLimit: 5,
    checksPendingRetryLimit: 60,
    sliceAttemptLimit: 3,
    retargetRetryLimit: 3,
    worktreeBaseRef: 'origin/main',
    githubLogin: 'ronin',
    // Needed by runJobs — with an undefined limit the pool starts nothing
    // and silently no-ops.
    tickConcurrency: 3,
    externalReviewConcurrency: 1,
  },
  concurrencyFor: () => 3,
  LABEL_DIRECT_ISSUE: 'ronin:issue-fix',
  LABEL_MANAGED: 'ronin',
  LABEL_STACK_PRS: 'ronin:stack-prs',
  LABEL_STATES: { ready: 'ronin:ready', 'in-progress': 'ronin:in-progress', blocked: 'ronin:blocked', done: 'ronin:done' },
}));

// What a scoped run did, in order (runScoped).
const order = vi.hoisted(() => [] as string[]);
vi.mock('@domains/ci/quota.js', () => ({
  followCiQuota: async () => {
    order.push('ci-quota');
  },
}));

// The kind and priority each job took its slot with, in order (#508).
const slotTurns = vi.hoisted(() => [] as Array<[string, number | undefined]>);
vi.mock('@platform/locks/locks.js', () => ({
  issueResource: (n: number) => `issue-${n}`,
  prResource: (n: number) => `pr-${n}`,
  tryLockResource: async () => true,
  unlockResource: async () => {},
  withResourceLock: async (_r: string, _m: string, fn: () => Promise<void>) => {
    await fn();
    return true;
  },
  withSlots: (kind: string, _l: number, _c: unknown, fn: () => Promise<unknown>, _label?: string, priority?: number) => {
    slotTurns.push([kind, priority]);
    return fn();
  },
  pinResources: async (resources: string[]) => {
    order.push(`pin ${resources.join(',')}`);
  },
  unpinResources: async () => {
    order.push('unpin');
  },
}));

const activeRepo = vi.fn();
const linearKey = vi.fn();
const currentCycle = vi.fn();
vi.mock('@platform/linear/linear-api.js', () => ({
  linearKey: (...args: unknown[]) => linearKey(...args),
  currentCycle: (...args: unknown[]) => currentCycle(...args),
}));

vi.mock('@platform/agents/repo-context.js', () => ({
  activeRepo: (...args: unknown[]) => activeRepo(...args),
}));

const recordSlicePr = vi.fn();
const markSliceMerged = vi.fn();
const hasRemainingSlices = vi.fn();
const seedSingleSlice = vi.fn();
const nextUnstartedSlice = vi.fn();
const getSlices = vi.fn();
vi.mock('@domains/slices/checklist.js', () => ({
  recordSlicePr: (...args: unknown[]) => recordSlicePr(...args),
  markSliceMerged: (...args: unknown[]) => markSliceMerged(...args),
  hasRemainingSlices: (...args: unknown[]) => hasRemainingSlices(...args),
  seedSingleSlice: (...args: unknown[]) => seedSingleSlice(...args),
  nextUnstartedSlice: (...args: unknown[]) => nextUnstartedSlice(...args),
  getSlices: (...args: unknown[]) => getSlices(...args),
}));

const addReaction = vi.fn();
const retargetDependents = vi.fn();
const incrementAttemptCount = vi.fn();
const setIssueState = vi.fn();
const closeIssueCompleted = vi.fn(async (..._args: unknown[]) => {});
const getIssueBody = vi.fn(async (..._args: unknown[]) => '');
const setIssueBody = vi.fn(async (..._args: unknown[]) => {});
const getPullRequestStatus = vi.fn();
const addIssueLabel = vi.fn();
const listAssignedIssues = vi.fn();
const listExternalOpenReviewThreads = vi.fn();
const setReviewStatus = vi.fn();
const setPullRequestBody = vi.fn();
const listIssueComments = vi.fn();
const resetAttemptCount = vi.fn();
const isTransientGhError = vi.fn();
const getFailedChecks = vi.fn();
const decrementAttemptCount = vi.fn();
const listTrackingIssues = vi.fn();
const listAssignedSpecPrs = vi.fn(async (): Promise<unknown[]> => []);
const listAllOpenRoninPrs = vi.fn(async (): Promise<unknown[]> => []);
const setPrState = vi.fn();
vi.mock('@platform/github/github.js', () => ({
  listAssignedSpecPrs: (...args: unknown[]) => listAssignedSpecPrs(...(args as [])),
  listAllOpenRoninPrs: (...args: unknown[]) => listAllOpenRoninPrs(...(args as [])),
  setPrState: (...args: unknown[]) => setPrState(...args),
  listTrackingIssues: (...args: unknown[]) => listTrackingIssues(...args),
  attemptCountFromLabels: (labels: string[]) => Number(labels.map((l) => l.match(/^ronin:attempts-(\d+)$/)?.[1]).find(Boolean) ?? 0),
  resetAttemptCount: (...args: unknown[]) => resetAttemptCount(...args),
  isTransientGhError: (...args: unknown[]) => isTransientGhError(...args),
  getIssueLabels: async () => ['ronin', 'ronin:in-progress'],
  addReaction: (...args: unknown[]) => addReaction(...args),
  retargetDependents: (...args: unknown[]) => retargetDependents(...args),
  incrementAttemptCount: (...args: unknown[]) => incrementAttemptCount(...args),
  setIssueState: (...args: unknown[]) => setIssueState(...args),
  closeIssueCompleted: (...args: unknown[]) => closeIssueCompleted(...args),
  getIssueBody: (...args: unknown[]) => getIssueBody(...args),
  setIssueBody: (...args: unknown[]) => setIssueBody(...args),
  getPullRequestStatus: (...args: unknown[]) => getPullRequestStatus(...args),
  addIssueLabel: (...args: unknown[]) => addIssueLabel(...args),
  listAssignedIssues: (...args: unknown[]) => listAssignedIssues(...args),
  listExternalOpenReviewThreads: (...args: unknown[]) => listExternalOpenReviewThreads(...args),
  setReviewStatus: (...args: unknown[]) => setReviewStatus(...args),
  setPullRequestBody: (...args: unknown[]) => setPullRequestBody(...args),
  listIssueComments: (...args: unknown[]) => listIssueComments(...args),
  changesRequestedOnHead: (...args: unknown[]) => changesRequestedOnHead(...args),
  getFailedChecks: (...args: unknown[]) => getFailedChecks(...args),
  decrementAttemptCount: (...args: unknown[]) => decrementAttemptCount(...args),
}));

// Done-ness lives in the local state now (processed-comments.ts, tested on
// its own); here it's still read off the 👀, as these tests set it up.
vi.mock('@platform/state/processed-comments.js', () => ({
  markProcessed: (c: { id: number; kind: string }) => addReaction(c.id, c.kind, 'eyes'),
}));

const incrementChecksPendingCount = vi.fn();
const resetChecksPendingCount = vi.fn();
const setLastReviewedSha = vi.fn();
const recordFailureSignature = vi.fn();
const forgetFailureSignature = vi.fn();
vi.mock('@platform/state/local-state.js', () => ({
  incrementChecksPendingCount: (...args: unknown[]) => incrementChecksPendingCount(...args),
  resetChecksPendingCount: (...args: unknown[]) => resetChecksPendingCount(...args),
  setLastReviewedSha: (...args: unknown[]) => setLastReviewedSha(...args),
  recordFailureSignature: (...args: unknown[]) => recordFailureSignature(...args),
  forgetFailureSignature: (...args: unknown[]) => forgetFailureSignature(...args),
  pruneFailureSignatures: vi.fn(),
  pruneInternalReviewedSha: vi.fn(),
}));

const worktreeDirFor = vi.fn();
const removeWorktree = vi.fn();
vi.mock('@platform/git/worktree.js', () => ({
  worktreeDirFor: (...args: unknown[]) => worktreeDirFor(...args),
  removeWorktree: (...args: unknown[]) => removeWorktree(...args),
}));

const findUnprocessedMentions = vi.fn();
const isFixCommentsCommand = vi.fn();
const answerPrMentions = vi.fn(async (..._args: unknown[]) => {});
const orders = vi.hoisted(() => ({ on: true }));
vi.mock('@domains/commands/mentions.js', () => ({
  findUnprocessedMentions: (...args: unknown[]) => findUnprocessedMentions(...args),
  isFixCommentsCommand: (...args: unknown[]) => isFixCommentsCommand(...args),
  answerPrMentions: (...args: unknown[]) => answerPrMentions(...args),
  commentOrders: () => orders.on,
}));

const runExternalReview = vi.fn();
vi.mock('@domains/review/publish.js', () => ({ runExternalReview }));
const sweepAutoMerge = vi.fn(async () => {});
vi.mock('@domains/commands/auto-merge.js', async (importOriginal) => ({ ...(await importOriginal<object>()), sweepAutoMerge: () => sweepAutoMerge() }));
// Done for every head unless a test says otherwise (#194).
const internalReviewDue = vi.fn(async () => false);
const runInternalReview = vi.fn();
vi.mock('@domains/review/internal.js', () => ({
  internalReviewDue: (...args: unknown[]) => internalReviewDue(...(args as [])),
  runInternalReview: (...args: unknown[]) => runInternalReview(...args),
}));

const changesRequestedOnHead = vi.fn();
const runAgentTask = vi.fn();
vi.mock('@platform/agents/agent-task.js', () => ({
  runAgentTask: (...args: unknown[]) => runAgentTask(...args),
}));

// The quota gate (#508): open unless a test closes it.
const gate = vi.hoisted(() => ({ wait: null as unknown, github: null as unknown, posted: [] as unknown[][] }));
vi.mock('@platform/quotas/gate.js', async () => {
  const { AgentQuotaError } = await import('@platform/agents/errors.js');
  return {
    quotaWait: async () => gate.wait,
    githubWait: async () => gate.github,
    isQuotaWait: (error: unknown) => error instanceof AgentQuotaError,
    logQuotaWait: () => {},
    postQuotaWait: async (...args: unknown[]) => {
      gate.posted.push(args);
    },
  };
});

const notifyBlocker = vi.fn();
vi.mock('@platform/notify/notifier.js', () => ({
  notifyBlocker: (...args: unknown[]) => notifyBlocker(...args),
}));

const findPrsNeedingReview = vi.fn();
vi.mock('@domains/review/external.js', () => ({
  findPrsNeedingReview: (...args: unknown[]) => findPrsNeedingReview(...args),
}));

const findIssuesNeedingSpike = vi.fn();
vi.mock('@domains/commands/spike.js', () => ({
  findIssuesNeedingSpike: (...args: unknown[]) => findIssuesNeedingSpike(...args),
}));

// The planner deciding (#501, decide: true): what it decides comes from the test.
const planWork = vi.fn();
// The double write (#501): what the quota leaves in the model, and the
// model's writes when the labels are its reflection (model.reflect, model.written).
const quotaWaits = vi.hoisted(() => [] as unknown[][]);
const model = vi.hoisted(() => ({ reflect: false, written: true, writes: [] as string[] }));
vi.mock('@domains/model/double-write.js', () => ({
  doubleWrite: () =>
    new Proxy(
      {},
      {
        get: (_, name) =>
          name === 'then'
            ? undefined
            : name === 'reflects'
              ? model.reflect
              : async (...args: unknown[]) => {
                  if (name === 'quotaWait') quotaWaits.push(args);
                  model.writes.push([String(name), ...args].join(' '));
                  return model.written;
                },
      },
    ),
}));
vi.mock('@domains/planner/planner.js', () => ({ planWork: (...args: unknown[]) => planWork(...args) }));
// The model's side of the ingest (#501, §8 step 3); the database is there only when a test says.
const ingest = vi.hoisted(() => ({ db: null as object | null, closedOutside: [] as number[], finished: [] as number[] }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => ingest.db }));
// The workspace's integrations (#501): ready, unless a test says what's missing.
const integrations = vi.hoisted(() => ({ missing: [] as string[] }));
vi.mock('@platform/integrations/registry/credentials.js', () => ({
  readiness: async () => ({ ready: integrations.missing.length === 0, missing: integrations.missing }),
}));
vi.mock('@domains/model/ingest.js', () => ({
  closedOutsideIssues: async () => ingest.closedOutside,
  finishClosedOutside: async (_db: unknown, _repo: string, number: number) => (ingest.finished.push(number), true),
  ingestTracker: async () => ({ read: 0, applied: 0 }),
  issuesConnectionOf: async () => null,
  workingIssues: async () => new Set<number>(),
}));
vi.mock('./planner-shadow.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  plannerDeps: (_hasSpec: unknown, opts: unknown) => ({ opts }),
}));

const {
  planIssue,
  discoverAssignedSpecs,
  specPathsOf,
  runScoped,
  runIssueStep,
  idleCommandJobs,
  specRevisionJobs,
  processSlicePr,
  processIssue,
  finishClosedIssues,
  adoptSpecOrigin,
  agentTaskFor,
  needsMoreInfo,
  discoverAssignedIssues,
  processExternalReviewCandidate,
  processTrustedFixCandidate,
  runExternalReviews,
  processSpikeCandidate,
  renderTrackingIssueBody,
  cycleFirst,
} = await import('./tick.js');
const { AgentQuotaError } = await import('@platform/agents/errors.js');

function issue(overrides: Partial<TrackingIssue> = {}): TrackingIssue {
  return { number: 228, title: 'Test issue', url: 'https://github.com/x/y/issues/228', labels: [], ...overrides };
}

function pr(overrides: Partial<StackedPr> = {}): StackedPr {
  return {
    number: 230,
    state: 'OPEN',
    reviewDecision: '',
    checksPassing: false,
    checksPending: false,
    mergeable: true,
    headRefName: 'ronin/228/slice-2',
    headRefOid: 'head230',
    baseRefName: 'ronin/228/slice-1',
    isDraft: false,
    // Already carries the cheat sheet, so tests about anything else don't
    // also exercise the footer write — see the 'command cheat sheet' tests.
    body: `Slice description\n\n${HELP_FOOTER_MARKER}`,
    sliceIndex: 1,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  gate.wait = null;
  gate.github = null;
  gate.posted = [];
  quotaWaits.length = 0;
  Object.assign(model, { reflect: false, written: true, writes: [] });
  recordSlicePr.mockResolvedValue(undefined);
  setPullRequestBody.mockResolvedValue(undefined);
  listIssueComments.mockResolvedValue([]);
  findUnprocessedMentions.mockResolvedValue([]);
  isFixCommentsCommand.mockReturnValue(false);
  listExternalOpenReviewThreads.mockResolvedValue([]);
  worktreeDirFor.mockReturnValue('/tmp/worktree');
  incrementAttemptCount.mockResolvedValue(1);
  getFailedChecks.mockResolvedValue([{ name: 'CI', log: '##[error]boom' }]);
  recordFailureSignature.mockResolvedValue(1);
  changesRequestedOnHead.mockResolvedValue(true);
  existsSync.mockReturnValue(true);
  getSlices.mockResolvedValue([]);
  hasRemainingSlices.mockResolvedValue(true); // preserves pre-existing merge test behavior by default
  listAssignedIssues.mockResolvedValue([]);
  setLastReviewedSha.mockResolvedValue(undefined);
  removeWorktree.mockResolvedValue(undefined);
  activeRepo.mockReturnValue({ productRepo: 'contoso/contoso', productRepoPath: '/tmp/repo', worktreeBasePath: '/tmp/worktrees' });
  readFile.mockResolvedValue('body\n{{spec_links}}\n');
});

describe('cycleFirst', () => {
  const issues = [issue({ number: 1 }), issue({ number: 2 }), issue({ number: 3 }), issue({ number: 4 })];

  it("puts the current cycle's issues first, each group in its order", async () => {
    linearKey.mockReturnValue('lin_api_x');
    currentCycle.mockResolvedValue({ number: 17, issues: [{ githubNumber: 4 }, { githubNumber: 2 }, { id: 'RED-9' }] });
    expect((await cycleFirst(issues)).map((i) => i.number)).toEqual([2, 4, 1, 3]);
  });

  it('keeps the order without a Linear key, or when Linear fails', async () => {
    linearKey.mockReturnValue(null);
    expect(await cycleFirst(issues)).toBe(issues);
    expect(currentCycle).not.toHaveBeenCalled();

    linearKey.mockReturnValue('lin_api_x');
    currentCycle.mockRejectedValue(new Error('Linear respondió 500'));
    expect((await cycleFirst(issues)).map((i) => i.number)).toEqual([1, 2, 3, 4]);
  });
});

describe('processSlicePr — Linear link', () => {
  const linkback = {
    authorLogin: 'linear-code[bot]',
    body: '<!-- linear-linkback -->\n<p><a href="https://linear.app/red-motos/issue/RED-214/extraer-un-componente">RED-214</a></p>',
  };
  const twoSlices = [
    { index: 0, title: 'Slice 1', checked: true, prNumber: 229 },
    { index: 1, title: 'Slice 2', checked: false, prNumber: 230 },
  ];

  it('links an intermediate slice with "Part of", above the cheat sheet', async () => {
    listIssueComments.mockResolvedValue([linkback]);
    getSlices.mockResolvedValue([...twoSlices, { index: 2, title: 'Slice 3', checked: false, prNumber: null }]);

    await processSlicePr(issue(), pr({ checksPending: true }), false);

    expect(listIssueComments).toHaveBeenCalledWith(228);
    expect(setPullRequestBody).toHaveBeenCalledWith(230, `Slice description\n\n<!-- ronin:linear -->\nPart of RED-214\n\n${HELP_FOOTER_MARKER}`);
  });

  it('links the last slice with "Fixes"', async () => {
    listIssueComments.mockResolvedValue([linkback]);
    getSlices.mockResolvedValue(twoSlices);

    await processSlicePr(issue(), pr({ checksPending: true }), false);

    expect(setPullRequestBody.mock.calls[0][1]).toContain('<!-- ronin:linear -->\nFixes RED-214');
  });

  it('reads the identifier from a PR already linked, without reading the issue', async () => {
    getSlices.mockResolvedValue(twoSlices);

    await processSlicePr(issue(), pr({ checksPending: true, body: `Slice\n\n<!-- ronin:linear -->\nFixes RED-214\n\n${HELP_FOOTER_MARKER}` }), false);

    expect(listIssueComments).not.toHaveBeenCalled();
    expect(setPullRequestBody).not.toHaveBeenCalled();
  });

  it('leaves the body alone when the issue has no Linear issue', async () => {
    listIssueComments.mockResolvedValue([{ authorLogin: 'oskr814', body: '<!-- linear-linkback -->\n<a href="https://linear.app/x/issue/RED-1">RED-1</a>' }]);

    await processSlicePr(issue(), pr({ checksPending: true }), false);

    expect(setPullRequestBody).not.toHaveBeenCalled();
  });

  it('still adds the cheat sheet when reading the issue fails', async () => {
    listIssueComments.mockRejectedValue(new Error('gh exploded'));

    await processSlicePr(issue(), pr({ body: 'Slice description', checksPending: true }), false);

    expect(setPullRequestBody.mock.calls[0][1]).not.toContain('ronin:linear');
    expect(setPullRequestBody.mock.calls[0][1]).toContain(HELP_FOOTER_MARKER);
  });
});

describe('processSlicePr — command cheat sheet', () => {
  it('appends the cheat sheet to a PR body that does not have it yet', async () => {
    await processSlicePr(issue(), pr({ body: 'Slice description', checksPending: true }), false);

    expect(setPullRequestBody).toHaveBeenCalledTimes(1);
    const [prNumber, body] = setPullRequestBody.mock.calls[0];
    expect(prNumber).toBe(230);
    expect(body).toMatch(/^Slice description\n\n/);
    expect(body).toContain(HELP_FOOTER_MARKER);
  });

  it('leaves a PR body that already has the cheat sheet untouched', async () => {
    await processSlicePr(issue(), pr({ checksPending: true }), false);

    expect(setPullRequestBody).not.toHaveBeenCalled();
  });

  it('keeps processing the slice when the body edit fails', async () => {
    setPullRequestBody.mockRejectedValue(new Error('gh exploded'));

    const stillInProgress = await processSlicePr(issue(), pr({ body: 'Slice description', checksPending: true, reviewDecision: 'CHANGES_REQUESTED' }), false);

    expect(stillInProgress).toBe(true);
    expect(runAgentTask).toHaveBeenCalledWith(expect.objectContaining({ type: 'fix-review', issueNumber: 228, prNumber: 230 }));
  });
});

describe('processSlicePr — non-bottom stacked PR', () => {
  it('waits quietly when checks are pending, never escalates or runs fix-e2e', async () => {
    const stillInProgress = await processSlicePr(issue(), pr({ checksPending: true, reviewDecision: '' }), false);

    expect(stillInProgress).toBe(true);
    expect(incrementAttemptCount).not.toHaveBeenCalled();
    expect(notifyBlocker).not.toHaveBeenCalled();
    expect(runAgentTask).not.toHaveBeenCalled();
  });
});

describe('processSlicePr — non-bottom stacked PR (regression)', () => {
  it('still runs fix-review when changes are requested, regardless of checks', async () => {
    const stillInProgress = await processSlicePr(issue(), pr({ checksPending: true, reviewDecision: 'CHANGES_REQUESTED' }), false);

    expect(stillInProgress).toBe(true);
    expect(runAgentTask).toHaveBeenCalledWith(expect.objectContaining({ type: 'fix-review', issueNumber: 228, prNumber: 230 }));
  });
});

describe('processSlicePr — changes requested on an older commit', () => {
  it('waits for a re-review instead of running fix-review or counting an attempt', async () => {
    changesRequestedOnHead.mockResolvedValue(false);

    const stillInProgress = await processSlicePr(issue(), pr({ reviewDecision: 'CHANGES_REQUESTED' }), false);

    expect(stillInProgress).toBe(true);
    expect(changesRequestedOnHead).toHaveBeenCalledWith(230);
    expect(incrementAttemptCount).not.toHaveBeenCalled();
    expect(runAgentTask).not.toHaveBeenCalled();
    expect(notifyBlocker).not.toHaveBeenCalled();
  });
});

describe('processSlicePr — bottom-of-stack PR (unchanged behavior)', () => {
  beforeEach(() => {
    worktreeDirFor.mockReturnValue('/tmp/worktree-bottom');
  });

  // #194: ronin reviews its own code once CI is green on the bottom PR's
  // head, before a person's approval or auto-merge count.
  it('runs the internal review on a green bottom PR whose head is not reviewed yet, approved or not', async () => {
    internalReviewDue.mockResolvedValue(true);
    for (const reviewDecision of ['', 'APPROVED'] as const) {
      runInternalReview.mockClear();
      const bottomPr = pr({
        number: 229,
        sliceIndex: 0,
        baseRefName: 'main',
        headRefName: 'ronin/228/slice-1',
        checksPassing: true,
        checksPending: false,
        reviewDecision,
      });

      expect(await processSlicePr(issue(), bottomPr, true)).toBe(true);
      expect(runInternalReview).toHaveBeenCalledWith(228, bottomPr);
    }
    internalReviewDue.mockResolvedValue(false);
  });

  // A commit status wakes no webhook: the PR that only waited for the
  // review merges right after it, not on the next tick.
  it('sweeps auto-merge once the internal review ends, and not when it fails', async () => {
    internalReviewDue.mockResolvedValue(true);
    const bottomPr = pr({
      number: 229,
      sliceIndex: 0,
      baseRefName: 'main',
      headRefName: 'ronin/228/slice-1',
      checksPassing: true,
      checksPending: false,
      reviewDecision: 'APPROVED',
    });
    sweepAutoMerge.mockClear();
    await processSlicePr(issue(), bottomPr, true);
    expect(sweepAutoMerge).toHaveBeenCalledTimes(1);
    sweepAutoMerge.mockClear();
    runInternalReview.mockRejectedValueOnce(new Error('se cortó'));
    await processSlicePr(issue(), bottomPr, true);
    expect(sweepAutoMerge).not.toHaveBeenCalled();
    internalReviewDue.mockResolvedValue(false);
  });

  it('does not run the internal review while CI is running or failing', async () => {
    internalReviewDue.mockResolvedValue(true);
    await processSlicePr(
      issue(),
      pr({ number: 229, sliceIndex: 0, baseRefName: 'main', headRefName: 'ronin/228/slice-1', checksPassing: false, checksPending: true }),
      true,
    );
    expect(runInternalReview).not.toHaveBeenCalled();
    internalReviewDue.mockResolvedValue(false);
  });

  it('goes on when the internal review fails, without blocking the issue', async () => {
    internalReviewDue.mockResolvedValue(true);
    runInternalReview.mockRejectedValueOnce(new Error('timeout'));
    const bottomPr = pr({ number: 229, sliceIndex: 0, baseRefName: 'main', headRefName: 'ronin/228/slice-1', checksPassing: true, checksPending: false });

    expect(await processSlicePr(issue(), bottomPr, true)).toBe(true);
    expect(setIssueState).not.toHaveBeenCalled();
    internalReviewDue.mockResolvedValue(false);
  });

  it('never merges an approved, green PR: waits for a human to merge it', async () => {
    const bottomPr = pr({
      number: 229,
      sliceIndex: 0,
      baseRefName: 'main',
      headRefName: 'ronin/228/slice-1',
      checksPassing: true,
      checksPending: false,
      reviewDecision: 'APPROVED',
    });

    const stillInProgress = await processSlicePr(issue(), bottomPr, true);

    expect(stillInProgress).toBe(true);
    expect(markSliceMerged).not.toHaveBeenCalled();
    expect(removeWorktree).not.toHaveBeenCalled();
    expect(setIssueState).not.toHaveBeenCalled();
  });

  it('waits without rebasing when the bottom PR is approved and green, even if main moved', async () => {
    const bottomPr = pr({
      number: 229,
      sliceIndex: 0,
      baseRefName: 'main',
      headRefName: 'ronin/228/slice-1',
      checksPassing: true,
      reviewDecision: 'APPROVED',
    });

    const stillInProgress = await processSlicePr(issue(), bottomPr, true);

    expect(stillInProgress).toBe(true);
    expect(incrementAttemptCount).not.toHaveBeenCalled();
    expect(runAgentTask).not.toHaveBeenCalled();
  });

  it("waits for the retarget when the bottom PR's base is not the root branch", async () => {
    const bottomPr = pr({ number: 229, sliceIndex: 0, baseRefName: 'ronin/228/slice-0', headRefName: 'ronin/228/slice-1' });
    incrementAttemptCount.mockResolvedValue(1);

    const stillInProgress = await processSlicePr(issue(), bottomPr, true);

    expect(stillInProgress).toBe(true);
    expect(incrementAttemptCount).toHaveBeenCalledWith(229);
    expect(setIssueState).not.toHaveBeenCalled();
    expect(runAgentTask).not.toHaveBeenCalled();
  });

  it('blocks the issue once the bottom PR has sat on the wrong base past retargetRetryLimit', async () => {
    const bottomPr = pr({ number: 229, sliceIndex: 0, baseRefName: 'ronin/228/slice-0', headRefName: 'ronin/228/slice-1' });
    incrementAttemptCount.mockResolvedValue(4);

    const stillInProgress = await processSlicePr(issue(), bottomPr, true);

    expect(stillInProgress).toBe(false);
    expect(setIssueState).toHaveBeenCalledWith(228, 'blocked');
  });

  it("uses the active repo's own worktreeBaseRef override, not config's, as the bottom PR's expected base", async () => {
    activeRepo.mockReturnValue({
      productRepo: 'contoso/contoso',
      productRepoPath: '/tmp/repo',
      worktreeBasePath: '/tmp/worktrees',
      worktreeBaseRef: 'origin/develop',
    });
    const bottomPr = pr({
      number: 229,
      sliceIndex: 0,
      baseRefName: 'develop',
      headRefName: 'ronin/228/slice-1',
      checksPassing: true,
      checksPending: false,
      reviewDecision: 'APPROVED',
    });

    await processSlicePr(issue(), bottomPr, true);

    expect(incrementAttemptCount).not.toHaveBeenCalled();
  });

  it('escalates once checksPendingRetryLimit is exceeded when checks never report', async () => {
    const bottomPr = pr({
      number: 229,
      sliceIndex: 0,
      baseRefName: 'main',
      headRefName: 'ronin/228/slice-1',
      checksPending: true,
    });
    incrementChecksPendingCount.mockResolvedValue(61); // > checksPendingRetryLimit (60)

    const stillInProgress = await processSlicePr(issue(), bottomPr, true);

    expect(stillInProgress).toBe(false);
    expect(notifyBlocker).toHaveBeenCalled();
    expect(incrementChecksPendingCount).toHaveBeenCalledWith(229);
    expect(incrementAttemptCount).not.toHaveBeenCalled(); // not a GitHub label swap
  });

  // Regression: previously this shared the same counter/limit as
  // e2eRetryLimit (2), so a still-running CI got escalated after just 2
  // ticks — see PR #239, whose Integration Tests run alone took longer than
  // that. checksPendingRetryLimit (60) gives CI a real chance to report.
  it('does not escalate a still-running CI well within checksPendingRetryLimit', async () => {
    const bottomPr = pr({
      number: 229,
      sliceIndex: 0,
      baseRefName: 'main',
      headRefName: 'ronin/228/slice-1',
      checksPending: true,
    });
    incrementChecksPendingCount.mockResolvedValue(3); // well under checksPendingRetryLimit (60)

    const stillInProgress = await processSlicePr(issue(), bottomPr, true);

    expect(stillInProgress).toBe(true);
    expect(notifyBlocker).not.toHaveBeenCalled();
    expect(runAgentTask).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'fix-e2e' }));
  });

  it('resets the checks-pending counter once checks conclude, pass or fail', async () => {
    const bottomPr = pr({
      number: 229,
      sliceIndex: 0,
      baseRefName: 'main',
      headRefName: 'ronin/228/slice-1',
      checksPassing: false,
      checksPending: false,
    });
    incrementAttemptCount.mockResolvedValue(1);

    await processSlicePr(issue(), bottomPr, true);

    expect(resetChecksPendingCount).toHaveBeenCalledWith(229);
  });
});

describe('processSlicePr — failing checks, by failure signature', () => {
  const failingBottom = () => pr({ number: 229, sliceIndex: 0, baseRefName: 'main', headRefName: 'ronin/228/slice-1' });

  it('runs fix-e2e while a failure has not repeated past the limit', async () => {
    recordFailureSignature.mockResolvedValue(2);

    const stillInProgress = await processSlicePr(issue(), failingBottom(), true);

    expect(stillInProgress).toBe(true);
    expect(getFailedChecks).toHaveBeenCalledWith(229);
    expect(recordFailureSignature).toHaveBeenCalledWith(229, expect.stringMatching(/^[0-9a-f]{16}$/));
    expect(runAgentTask).toHaveBeenCalledWith(expect.objectContaining({ type: 'fix-e2e', issueNumber: 228, prNumber: 229 }));
    expect(notifyBlocker).not.toHaveBeenCalled();
  });

  it('blocks when the same failure comes back past the limit, naming what keeps failing', async () => {
    getFailedChecks.mockResolvedValue([{ name: 'CI', log: ' FAIL  src/a.spec.ts > guarda el pedido' }]);
    recordFailureSignature.mockResolvedValue(3);

    const stillInProgress = await processSlicePr(issue(), failingBottom(), true);

    expect(stillInProgress).toBe(false);
    expect(setIssueState).toHaveBeenCalledWith(228, 'blocked');
    expect(runAgentTask).not.toHaveBeenCalled();
    const blocker = notifyBlocker.mock.calls[0][0];
    expect(blocker.reason).toMatch(/misma falla/);
    expect(blocker.excerpt).toContain('fail src/a.spec.ts > guarda el pedido');
  });

  it('keeps going past E2E_RETRY_LIMIT attempts while each one fails differently', async () => {
    incrementAttemptCount.mockResolvedValue(4);
    recordFailureSignature.mockResolvedValue(1);

    const stillInProgress = await processSlicePr(issue(), failingBottom(), true);

    expect(stillInProgress).toBe(true);
    expect(runAgentTask).toHaveBeenCalledWith(expect.objectContaining({ type: 'fix-e2e', issueNumber: 228, prNumber: 229 }));
  });

  it('blocks at the hard limit even when every failure is new', async () => {
    incrementAttemptCount.mockResolvedValue(6);
    recordFailureSignature.mockResolvedValue(1);

    const stillInProgress = await processSlicePr(issue(), failingBottom(), true);

    expect(stillInProgress).toBe(false);
    expect(notifyBlocker.mock.calls[0][0].reason).toMatch(/sin converger/);
    expect(setIssueState).toHaveBeenCalledWith(228, 'blocked');
  });

  it('neither counts nor runs fix-e2e when the checks failed only for the Actions minutes (#491)', async () => {
    getFailedChecks.mockResolvedValue([{ name: 'CI', log: '', outOfMinutes: true }]);

    const stillInProgress = await processSlicePr(issue(), failingBottom(), true);

    expect(stillInProgress).toBe(true);
    expect(incrementAttemptCount).not.toHaveBeenCalled();
    expect(recordFailureSignature).not.toHaveBeenCalled();
    expect(runAgentTask).not.toHaveBeenCalled();
  });

  it('takes the attempt back when fix-e2e runs out of Claude quota before trying (#491)', async () => {
    recordFailureSignature.mockResolvedValue(1);
    runAgentTask.mockRejectedValueOnce(new AgentQuotaError('limit'));
    decrementAttemptCount.mockResolvedValue(undefined);

    await expect(processSlicePr(issue(), failingBottom(), true)).rejects.toBeInstanceOf(AgentQuotaError);

    expect(decrementAttemptCount).toHaveBeenCalledWith(229);
    expect(forgetFailureSignature).toHaveBeenCalledWith(229, recordFailureSignature.mock.calls[0][1]);
    expect(quotaWaits).toEqual([[228, expect.any(AgentQuotaError), 229]]);
  });

  it('falls back to counting attempts against E2E_RETRY_LIMIT when the checks cannot be read', async () => {
    getFailedChecks.mockRejectedValue(new Error('HTTP 502'));
    incrementAttemptCount.mockResolvedValue(3);

    const stillInProgress = await processSlicePr(issue(), failingBottom(), true);

    expect(stillInProgress).toBe(false);
    expect(recordFailureSignature).not.toHaveBeenCalled();
    expect(notifyBlocker.mock.calls[0][0].reason).toBe('E2E fallando persistentemente tras el límite de reintentos');
  });
});

describe('processSlicePr — mentions found on an already-mergeable bottom PR (regression)', () => {
  beforeEach(() => {
    worktreeDirFor.mockReturnValue('/tmp/worktree-bottom');
  });

  it('re-reads fresh PR state after review-request, instead of acting on the stale snapshot', async () => {
    const bottomPr = pr({
      number: 229,
      sliceIndex: 0,
      baseRefName: 'main',
      headRefName: 'ronin/228/slice-1',
      checksPassing: false, // stale snapshot taken before the mention landed
      reviewDecision: '',
    });
    findUnprocessedMentions.mockResolvedValue([{ id: 1, kind: 'issue', body: '@ronin fijate esto', reactionsEyes: 0 }]);
    getPullRequestStatus.mockResolvedValue({ ...bottomPr, checksPassing: true, reviewDecision: 'APPROVED' });

    const stillInProgress = await processSlicePr(issue(), bottomPr, true);

    expect(runAgentTask).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'review-request',
        issueNumber: 228,
        prNumber: 229,
        mentions: [{ id: 1, kind: 'issue', body: '@ronin fijate esto', reactionsEyes: 0 }],
      }),
    );
    expect(stillInProgress).toBe(true);
    expect(getPullRequestStatus).toHaveBeenCalledWith(229);
  });

  it('posts a ronin/review commit status: pending before the agent run, success after', async () => {
    const bottomPr = pr({ number: 229, sliceIndex: 0, baseRefName: 'main', headRefName: 'ronin/228/slice-1', reviewDecision: '' });
    findUnprocessedMentions.mockResolvedValue([{ id: 1, kind: 'issue', body: '@ronin fijate esto', reactionsEyes: 0 }]);
    getPullRequestStatus.mockResolvedValue({ ...bottomPr, checksPassing: true, reviewDecision: 'APPROVED' });

    await processSlicePr(issue(), bottomPr, true);

    expect(setReviewStatus).toHaveBeenCalledWith(229, 'pending', expect.any(String));
    expect(setReviewStatus).toHaveBeenCalledWith(229, 'success', expect.any(String));
  });

  it('posts a ronin/review error status when the review agent throws', async () => {
    const bottomPr = pr({ number: 229, sliceIndex: 0, baseRefName: 'main', headRefName: 'ronin/228/slice-1', reviewDecision: '' });
    findUnprocessedMentions.mockResolvedValue([{ id: 1, kind: 'issue', body: '@ronin fijate esto', reactionsEyes: 0 }]);
    runAgentTask.mockRejectedValueOnce(new Error('claude -p timeout'));

    await processSlicePr(issue(), bottomPr, true);

    expect(setReviewStatus).toHaveBeenCalledWith(229, 'error', expect.any(String));
  });
});

describe('processSlicePr — /fix-comments command', () => {
  beforeEach(() => {
    worktreeDirFor.mockReturnValue('/tmp/worktree-bottom');
  });

  function bottomPrReadyToMerge(overrides: Partial<StackedPr> = {}): StackedPr {
    return pr({
      number: 229,
      sliceIndex: 0,
      baseRefName: 'main',
      headRefName: 'ronin/228/slice-1',
      checksPassing: true,
      reviewDecision: 'APPROVED',
      ...overrides,
    });
  }

  it('runs fix-comments with the fetched external threads, and reacts to the command comment', async () => {
    const commandComment = { id: 1, kind: 'issue' as const, body: '@ronin /fix-comments', reactionsEyes: 0 };
    findUnprocessedMentions.mockResolvedValue([commandComment]);
    isFixCommentsCommand.mockImplementation((body: string) => body.includes('/fix-comments'));
    listExternalOpenReviewThreads.mockResolvedValue([{ id: 'T1', body: 'finding from Copilot' }]);
    const bottomPr = bottomPrReadyToMerge();
    getPullRequestStatus.mockResolvedValue(bottomPr);

    await processSlicePr(issue(), bottomPr, true);

    expect(listExternalOpenReviewThreads).toHaveBeenCalledWith(229, 'ronin');
    expect(runAgentTask).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'fix-comments',
        issueNumber: 228,
        prNumber: 229,
        trigger: [commandComment],
        openThreads: [{ id: 'T1', body: 'finding from Copilot' }],
      }),
    );
    expect(addReaction).toHaveBeenCalledWith(1, 'issue', 'eyes');
  });

  it('does not route a command comment through review-request', async () => {
    const commandComment = { id: 1, kind: 'issue' as const, body: '@ronin /fix-comments', reactionsEyes: 0 };
    findUnprocessedMentions.mockResolvedValue([commandComment]);
    isFixCommentsCommand.mockImplementation((body: string) => body.includes('/fix-comments'));
    const bottomPr = bottomPrReadyToMerge();
    getPullRequestStatus.mockResolvedValue(bottomPr);

    await processSlicePr(issue(), bottomPr, true);

    expect(runAgentTask).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'review-request' }));
  });

  it('routes an inline review-comment /fix-comments command through fix-comments, not review-request', async () => {
    const commandComment = { id: 5, kind: 'review' as const, body: '@ronin /fix-comments', reactionsEyes: 0 };
    findUnprocessedMentions.mockResolvedValue([commandComment]);
    isFixCommentsCommand.mockImplementation((body: string) => body.includes('/fix-comments'));
    listExternalOpenReviewThreads.mockResolvedValue([]);
    const bottomPr = bottomPrReadyToMerge();
    getPullRequestStatus.mockResolvedValue(bottomPr);

    await processSlicePr(issue(), bottomPr, true);

    expect(runAgentTask).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'fix-comments',
        issueNumber: 228,
        prNumber: 229,
        trigger: [commandComment],
        openThreads: [],
      }),
    );
    expect(runAgentTask).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'review-request' }));
    expect(addReaction).toHaveBeenCalledWith(5, 'review', 'eyes');
  });

  it('splits a plain mention and a command mention into review-request and fix-comments respectively', async () => {
    const plainMention = { id: 1, kind: 'issue' as const, body: '@ronin fijate esto', reactionsEyes: 0 };
    const commandComment = { id: 2, kind: 'issue' as const, body: '@ronin /fix-comments', reactionsEyes: 0 };
    findUnprocessedMentions.mockResolvedValue([plainMention, commandComment]);
    isFixCommentsCommand.mockImplementation((body: string) => body.includes('/fix-comments'));
    const bottomPr = bottomPrReadyToMerge();
    getPullRequestStatus.mockResolvedValue(bottomPr);

    await processSlicePr(issue(), bottomPr, true);

    expect(runAgentTask).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'review-request',
        issueNumber: 228,
        prNumber: 229,
        mentions: [plainMention],
      }),
    );
    expect(runAgentTask).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'fix-comments',
        issueNumber: 228,
        prNumber: 229,
        trigger: [commandComment],
        openThreads: [],
      }),
    );
    expect(addReaction).toHaveBeenCalledWith(1, 'issue', 'eyes');
    expect(addReaction).toHaveBeenCalledWith(2, 'issue', 'eyes');
  });

  it('does not react to the command comment when the fix-comments task throws, so the next tick retries it', async () => {
    const commandComment = { id: 1, kind: 'issue' as const, body: '@ronin /fix-comments', reactionsEyes: 0 };
    findUnprocessedMentions.mockResolvedValue([commandComment]);
    isFixCommentsCommand.mockImplementation((body: string) => body.includes('/fix-comments'));
    runAgentTask.mockImplementation(async (task) => {
      if (task.type === 'fix-comments') throw new Error('boom');
    });
    const bottomPr = bottomPrReadyToMerge();
    getPullRequestStatus.mockResolvedValue(bottomPr);

    await processSlicePr(issue(), bottomPr, true);

    expect(addReaction).not.toHaveBeenCalledWith(1, 'issue', 'eyes');
  });

  it('does not fetch external threads or run fix-comments when there is no command mention', async () => {
    findUnprocessedMentions.mockResolvedValue([]);
    const bottomPr = bottomPrReadyToMerge();
    getPullRequestStatus.mockResolvedValue(bottomPr);

    await processSlicePr(issue(), bottomPr, true);

    expect(listExternalOpenReviewThreads).not.toHaveBeenCalled();
    expect(runAgentTask).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'fix-comments' }));
  });
});

describe('processIssue — starting a next slice while the stack is still open', () => {
  function openBottomPr(): StackedPr {
    return pr({
      number: 229,
      sliceIndex: 0,
      baseRefName: 'main',
      headRefName: 'ronin/228/slice-1',
      checksPassing: true,
      checksPending: false,
      reviewDecision: '', // not yet approved, so it stays open — stack.length stays 1
    });
  }

  beforeEach(() => {
    nextUnstartedSlice.mockResolvedValue({ index: 1, title: 'Slice 2', checked: false, prNumber: null });
  });

  it('does not start the next slice when the issue lacks ronin:stack-prs', async () => {
    const result = await processIssue(issue({ labels: [] }), [openBottomPr()]);

    expect(result).toBeNull();
    expect(runAgentTask).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'implement-slice' }));
  });

  it('starts the next slice, stacked, when the issue carries ronin:stack-prs', async () => {
    const result = await processIssue(issue({ labels: ['ronin:stack-prs'] }), [openBottomPr()]);

    expect(result).toEqual({ issue: issue({ labels: ['ronin:stack-prs'] }), index: 1, title: 'Slice 2', stackSize: 1 });
  });
});

describe('finishClosedIssues — closed issues still labeled in-progress', () => {
  const slice = (index: number, checked: boolean, prNumber: number | null) => ({ index, title: `Slice ${index + 1}`, checked, prNumber });

  beforeEach(() => {
    listTrackingIssues.mockResolvedValue([issue()]);
  });

  it('marks done one whose slices all merged', async () => {
    getSlices.mockResolvedValue([slice(0, true, 229)]);
    await finishClosedIssues([]);
    expect(setIssueState).toHaveBeenCalledWith(228, 'done');
  });

  it('marks done one closed by hand with a slice never merged and no PR open', async () => {
    getSlices.mockResolvedValue([slice(0, true, 229), slice(1, false, 230), slice(2, false, null)]);
    getPullRequestStatus.mockResolvedValue(pr({ number: 230, state: 'CLOSED' }));
    await finishClosedIssues([]);
    expect(setIssueState).toHaveBeenCalledWith(228, 'done');
  });

  it('waits while a pending slice still has its PR open', async () => {
    getSlices.mockResolvedValue([slice(0, false, 229)]);
    await finishClosedIssues([pr({ number: 229 })]);
    expect(setIssueState).not.toHaveBeenCalled();
    expect(getPullRequestStatus).not.toHaveBeenCalled();
  });

  describe('with reflect, from the model', () => {
    beforeEach(() => {
      activeRepo.mockReturnValue({ productRepo: 'contoso/contoso', productRepoPath: '/tmp/repo', model: { write: true, decide: true, reflect: true } });
      Object.assign(ingest, { db: {}, closedOutside: [228, 240], finished: [] });
    });

    afterEach(() => {
      ingest.db = null;
    });

    it('finishes the works closed outside once no PR of theirs is open, without reading the labels', async () => {
      getSlices.mockImplementation(async (n: number) => (n === 228 ? [slice(0, true, 229)] : [slice(0, false, 241)]));

      await finishClosedIssues([pr({ number: 241 })]);

      expect(ingest.finished).toEqual([228]);
      expect(listTrackingIssues).not.toHaveBeenCalledWith('in-progress', 'closed');
      expect(setIssueState).not.toHaveBeenCalled();
    });
  });
});

describe('agentTaskFor', () => {
  it('routes to implement-slice for a spec tracking issue without the direct-issue label', () => {
    expect(agentTaskFor(issue({ labels: [] }), 2, 'Tabla de citas')).toEqual(
      expect.objectContaining({
        type: 'implement-slice',
        issueNumber: 228,
        sliceIndex: 2,
        sliceTitle: 'Tabla de citas',
      }),
    );
  });

  it('routes to fix-issue for an issue labeled ronin:issue-fix', () => {
    expect(agentTaskFor(issue({ labels: ['ronin:issue-fix'] }), 0, 'Fix — Login redirects to 404')).toEqual(
      expect.objectContaining({
        type: 'fix-issue',
        issueNumber: 228,
        sliceIndex: 0,
        sliceTitle: 'Fix — Login redirects to 404',
      }),
    );
  });
});

describe('needsMoreInfo', () => {
  it('is true when the agent ends its response with RONIN_STATUS: needs-info', () => {
    expect(needsMoreInfo('Some notes.\nRONIN_STATUS: needs-info')).toBe(true);
  });

  it('is false when the agent ends its response with RONIN_STATUS: done', () => {
    expect(needsMoreInfo('Opened PR #42.\nRONIN_STATUS: done')).toBe(false);
  });

  it('is false when the marker is missing entirely', () => {
    expect(needsMoreInfo('Opened PR #42.')).toBe(false);
  });
});

describe('processIssue — slices merged by a human', () => {
  const merged = { number: 229, state: 'MERGED', headRefName: 'ronin/228/slice-1', baseRefName: 'main' };

  it('checks off the merged slice, retargets what was stacked on it, and marks the issue done when it was the last', async () => {
    getSlices.mockResolvedValue([{ index: 0, title: 'Slice 1', checked: false, prNumber: 229 }]);
    getPullRequestStatus.mockResolvedValue(merged);
    nextUnstartedSlice.mockResolvedValue(null);
    hasRemainingSlices.mockResolvedValue(false);

    await processIssue(issue(), []);

    expect(markSliceMerged).toHaveBeenCalledWith(228, 0);
    expect(retargetDependents).toHaveBeenCalledWith('ronin/228/slice-1', 'main');
    expect(setIssueState).toHaveBeenCalledWith(228, 'done');
    // And closes it, after: closed while in-progress, finishClosedIssues would take it.
    expect(closeIssueCompleted).toHaveBeenCalledWith(228);
    expect(setIssueState.mock.invocationCallOrder[0]).toBeLessThan(closeIssueCompleted.mock.invocationCallOrder[0]);
  });

  it('with reflect, writes done in the model and leaves the labels and the close to its reflection', async () => {
    getSlices.mockResolvedValue([{ index: 0, title: 'Slice 1', checked: false, prNumber: 229 }]);
    getPullRequestStatus.mockResolvedValue(merged);
    nextUnstartedSlice.mockResolvedValue(null);
    hasRemainingSlices.mockResolvedValue(false);
    model.reflect = true;

    await processIssue(issue(), []);

    expect(model.writes).toContain('state 228 done');
    expect(setIssueState).not.toHaveBeenCalled();
    expect(closeIssueCompleted).not.toHaveBeenCalled();
  });

  it('with reflect, puts the label and closes the issue itself when the model could not write it', async () => {
    getSlices.mockResolvedValue([{ index: 0, title: 'Slice 1', checked: false, prNumber: 229 }]);
    getPullRequestStatus.mockResolvedValue(merged);
    nextUnstartedSlice.mockResolvedValue(null);
    hasRemainingSlices.mockResolvedValue(false);
    Object.assign(model, { reflect: true, written: false });

    await processIssue(issue(), []);

    expect(setIssueState).toHaveBeenCalledWith(228, 'done');
    expect(closeIssueCompleted).toHaveBeenCalledWith(228);
  });

  it('hands the next slice its new base in the same tick', async () => {
    getSlices.mockResolvedValue([
      { index: 0, title: 'Slice 1', checked: false, prNumber: 229 },
      { index: 1, title: 'Slice 2', checked: false, prNumber: 230 },
    ]);
    getPullRequestStatus.mockResolvedValue(merged);
    worktreeDirFor.mockReturnValue('/tmp/worktree');

    await processIssue(issue(), [pr({ number: 230, sliceIndex: 1, baseRefName: 'ronin/228/slice-1', headRefName: 'ronin/228/slice-2', checksPending: true })]);

    expect(markSliceMerged).toHaveBeenCalledWith(228, 0);
    expect(markSliceMerged).not.toHaveBeenCalledWith(228, 1);
    // The retargeted base already counts as the root branch: no attempt spent waiting on it.
    expect(incrementAttemptCount).not.toHaveBeenCalled();
  });

  it('leaves a slice whose PR was closed without merging for the empty-stack check to escalate', async () => {
    getSlices.mockResolvedValue([{ index: 0, title: 'Slice 1', checked: false, prNumber: 229 }]);
    getPullRequestStatus.mockResolvedValue({ ...merged, state: 'CLOSED' });
    nextUnstartedSlice.mockResolvedValue(null);
    hasRemainingSlices.mockResolvedValue(true);

    await processIssue(issue(), []);

    expect(markSliceMerged).not.toHaveBeenCalled();
    expect(notifyBlocker).toHaveBeenCalled();
    expect(setIssueState).toHaveBeenCalledWith(228, 'blocked');
  });
});

describe('discoverAssignedIssues', () => {
  it('labels, seeds, and starts an assigned issue not yet ronin-managed', async () => {
    listAssignedIssues.mockResolvedValue([{ number: 500, title: 'Login redirects to 404' }]);

    const started = await discoverAssignedIssues();

    expect(addIssueLabel).toHaveBeenCalledWith(500, 'ronin');
    expect(addIssueLabel).toHaveBeenCalledWith(500, 'ronin:issue-fix');
    expect(seedSingleSlice).toHaveBeenCalledWith(500, 'Fix — Login redirects to 404');
    expect(setIssueState).toHaveBeenCalledWith(500, 'in-progress');
    // Returned so tickOneRepo can start this issue's first slice the same
    // tick, instead of waiting for a listTrackingIssues re-read that can lag
    // behind the label just applied above — see the function's doc comment.
    expect(started).toEqual([
      { number: 500, title: 'Login redirects to 404', url: expect.stringContaining('/issues/500'), labels: ['ronin', 'ronin:issue-fix', 'ronin:in-progress'] },
    ]);
  });

  it('does nothing when there are no newly-assigned issues', async () => {
    listAssignedIssues.mockResolvedValue([]);

    await discoverAssignedIssues();

    expect(addIssueLabel).not.toHaveBeenCalled();
    expect(seedSingleSlice).not.toHaveBeenCalled();
    expect(setIssueState).not.toHaveBeenCalled();
  });

  // Regression: this function runs directly in tick(), outside runIssueStep's
  // safety net, so a failure processing one issue must not escape and
  // abort the whole tick — it must escalate that one issue and move on.
  it('escalates instead of throwing when processing an assigned issue fails', async () => {
    listAssignedIssues.mockResolvedValue([{ number: 501, title: 'Crashes on load' }]);
    addIssueLabel.mockRejectedValueOnce(new Error('gh: HTTP 500'));
    setIssueState.mockResolvedValue(undefined);

    await expect(discoverAssignedIssues()).resolves.toEqual([]);

    expect(notifyBlocker).toHaveBeenCalled();
    expect(setIssueState).toHaveBeenCalledWith(501, 'blocked');
  });
});

describe('processExternalReviewCandidate', () => {
  const candidate = {
    prNumber: 305,
    headRefName: 'someone-else/feature-x',
    headSha: 'abc123',
    baseRefName: 'main',
    threadHistory: [],
    openThreads: [],
    mentions: [],
    canExecute: true,
  };

  it('runs the external review and records the reviewed SHA on success', async () => {
    runExternalReview.mockResolvedValue(undefined);

    await processExternalReviewCandidate(candidate);

    expect(runExternalReview).toHaveBeenCalledWith(candidate);
    expect(setLastReviewedSha).toHaveBeenCalledWith(305, 'abc123');
  });

  it('does not record the SHA when the review throws', async () => {
    runExternalReview.mockRejectedValue(new Error('claude -p timed out'));

    await expect(processExternalReviewCandidate(candidate)).resolves.toBeUndefined();

    expect(setLastReviewedSha).not.toHaveBeenCalled();
  });

  it('swallows the error instead of propagating it', async () => {
    runExternalReview.mockRejectedValue(new Error('boom'));

    await expect(processExternalReviewCandidate(candidate)).resolves.not.toThrow();
  });

  it('reacts with eyes on each mention that triggered the run, after a successful run', async () => {
    runExternalReview.mockResolvedValue(undefined);
    const withMentions = {
      ...candidate,
      mentions: [{ id: 7, kind: 'issue' as const, body: '@ronin-agent revisá', reactionsEyes: 0, authorLogin: 'someone' }],
    };

    await processExternalReviewCandidate(withMentions);

    expect(addReaction).toHaveBeenCalledWith(7, 'issue', 'eyes');
  });

  it('does not react to mentions when the review throws, so the next tick retries them', async () => {
    runExternalReview.mockRejectedValue(new Error('boom'));
    const withMentions = {
      ...candidate,
      mentions: [{ id: 7, kind: 'issue' as const, body: '@ronin-agent revisá', reactionsEyes: 0, authorLogin: 'someone' }],
    };

    await processExternalReviewCandidate(withMentions);

    expect(addReaction).not.toHaveBeenCalled();
  });

  it('does not react at all when there were no mentions', async () => {
    runExternalReview.mockResolvedValue(undefined);

    await processExternalReviewCandidate(candidate);

    expect(addReaction).not.toHaveBeenCalled();
  });
});

describe('processSpikeCandidate', () => {
  const candidate = {
    issueNumber: 571,
    appName: 'backoffice',
    instruction: 'revisá el flujo de login',
    trigger: [{ id: 7, kind: 'issue' as const, body: '@ronin /spike backoffice revisá el flujo de login', reactionsEyes: 0, authorLogin: 'someone' }],
  };

  it('runs the spike agent task and reacts to the trigger comment on success', async () => {
    runAgentTask.mockResolvedValue(undefined);

    await processSpikeCandidate(candidate);

    expect(runAgentTask).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'spike',
        issueNumber: 571,
        appName: 'backoffice',
        instruction: 'revisá el flujo de login',
        trigger: candidate.trigger,
      }),
    );
    expect(addReaction).toHaveBeenCalledWith(7, 'issue', 'eyes');
  });

  it('cleans up the spike worktree on success', async () => {
    runAgentTask.mockResolvedValue(undefined);

    await processSpikeCandidate(candidate);

    expect(removeWorktree).toHaveBeenCalledWith('ronin/571/spike');
  });

  it('does not react to the trigger when the agent task throws, so the next tick retries it', async () => {
    runAgentTask.mockRejectedValue(new Error('boom'));

    await processSpikeCandidate(candidate);

    expect(addReaction).not.toHaveBeenCalled();
  });

  it('still cleans up the worktree when the agent task throws', async () => {
    runAgentTask.mockRejectedValue(new Error('boom'));

    await processSpikeCandidate(candidate);

    expect(removeWorktree).toHaveBeenCalledWith('ronin/571/spike');
  });

  it('swallows the error instead of propagating it', async () => {
    runAgentTask.mockRejectedValue(new Error('boom'));

    await expect(processSpikeCandidate(candidate)).resolves.not.toThrow();
  });
});

describe('processTrustedFixCandidate', () => {
  const candidate = {
    prNumber: 599,
    headRefName: 'feat/cambio-cliente',
    trigger: [{ id: 9, kind: 'issue' as const, body: '@ronin /fix-comments', reactionsEyes: 0, authorLogin: 'someone' }],
    openThreads: [{ id: 'T5', body: 'BranchId reasignado incondicionalmente' }],
  };

  it('runs the fix-comments-external agent task', async () => {
    runAgentTask.mockResolvedValue(undefined);

    await processTrustedFixCandidate(candidate);

    expect(runAgentTask).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'fix-comments-external',
        prNumber: 599,
        headRefName: 'feat/cambio-cliente',
        trigger: candidate.trigger,
        openThreads: candidate.openThreads,
      }),
    );
  });

  it('reacts with eyes on the trigger comment(s), after a successful run', async () => {
    runAgentTask.mockResolvedValue(undefined);

    await processTrustedFixCandidate(candidate);

    expect(addReaction).toHaveBeenCalledWith(9, 'issue', 'eyes');
  });

  it('does not react when the agent task throws, so the next tick retries it', async () => {
    runAgentTask.mockRejectedValue(new Error('boom'));

    await processTrustedFixCandidate(candidate);

    expect(addReaction).not.toHaveBeenCalled();
  });

  it("leaves alone a request from the tablero it couldn't take: another process has it", async () => {
    const asked = { id: 31, kind: 'command' as const, body: 'Agregá un test', reactionsEyes: 0, authorLogin: 'ana-dev' };
    await processTrustedFixCandidate({ ...candidate, trigger: [asked] });
    expect(runAgentTask).not.toHaveBeenCalled();
  });

  it('swallows the error instead of propagating it', async () => {
    runAgentTask.mockRejectedValue(new Error('boom'));

    await expect(processTrustedFixCandidate(candidate)).resolves.not.toThrow();
  });
});

describe('renderTrackingIssueBody', () => {
  it('links spec files against the global default branch when the active repo has no override', async () => {
    const body = await renderTrackingIssueBody(['docs/ronin/specs/foo.md']);

    expect(body).toContain('https://github.com/contoso/contoso/blob/main/docs/ronin/specs/foo.md');
  });

  it("links spec files against the active repo's own worktreeBaseRef override, not the global default", async () => {
    activeRepo.mockReturnValue({
      productRepo: 'northwind/shoppingcart',
      productRepoPath: '/tmp/repo',
      worktreeBasePath: '/tmp/worktrees',
      worktreeBaseRef: 'origin/develop',
    });

    const body = await renderTrackingIssueBody(['docs/ronin/specs/foo.md']);

    expect(body).toContain('https://github.com/northwind/shoppingcart/blob/develop/docs/ronin/specs/foo.md');
  });
});

// Wiring coverage for the extraction in final review Fix 4: external review
// used to live inline in tickOneRepo, after an early `return` on an
// unrelated listAllOpenRoninPrs failure — untestable on its own, and
// silently skipped for a whole tick whenever that unrelated call flaked.
describe('runScoped', () => {
  const candidate = (prNumber: number) => ({
    prNumber,
    headRefName: 'feature',
    headSha: `sha${prNumber}`,
    baseRefName: 'main',
    threadHistory: [],
    openThreads: [],
    mentions: [],
    canExecute: true,
  });

  beforeEach(() => {
    activeRepo.mockReturnValue({ productRepo: 'acme/product' });
    runExternalReview.mockReset().mockResolvedValue(undefined);
    listTrackingIssues.mockReset();
    findPrsNeedingReview.mockReset();
  });

  // #501: until the workspace has issues, code and an agent, nothing of its repos runs.
  it('runs nothing of a repo whose workspace still needs its integrations', async () => {
    findPrsNeedingReview.mockResolvedValue({ reviewCandidates: [candidate(41)], trustedFixCandidates: [], threadMentionCandidates: [] });
    ingest.db = {};
    integrations.missing = ['issues', 'agent'];

    try {
      await runScoped({ flows: ['review'], resources: ['pr-41'] });
    } finally {
      ingest.db = null;
      integrations.missing = [];
    }

    expect(findPrsNeedingReview).not.toHaveBeenCalled();
    expect(runExternalReview).not.toHaveBeenCalled();
  });

  it("runs only the event's flows, narrowed to its resources", async () => {
    // Even if discovery hands back more, only the event's PR is worked on.
    findPrsNeedingReview.mockResolvedValue({ reviewCandidates: [candidate(41), candidate(42)], trustedFixCandidates: [], threadMentionCandidates: [] });

    await runScoped({ flows: ['review'], resources: ['pr-41'] });

    expect(findPrsNeedingReview).toHaveBeenCalledWith([41]);
    expect(runExternalReview).toHaveBeenCalledTimes(1);
    expect(runExternalReview).toHaveBeenCalledWith(expect.objectContaining({ prNumber: 41 }));
    // The issue pipeline isn't one of the event's flows: not even listed.
    expect(listTrackingIssues).not.toHaveBeenCalled();
  });
  // #474: a review holding the PR kept the CI parked for as long as it ran.
  it("checks the Actions minutes before waiting for the event's PR", async () => {
    findPrsNeedingReview.mockResolvedValue({ reviewCandidates: [], trustedFixCandidates: [], threadMentionCandidates: [] });
    order.length = 0;

    await runScoped({ flows: ['review', 'ci-quota'], resources: ['pr-575'] });

    expect(order).toEqual(['ci-quota', 'pin pr-575', 'unpin']);
  });

  it('takes no PR at all when the minutes are all the event moves', async () => {
    order.length = 0;
    const onPinned = vi.fn(async () => {});

    await runScoped({ flows: ['ci-quota'], resources: ['pr-575'] }, onPinned);

    expect(order).toEqual(['ci-quota']);
    expect(onPinned).toHaveBeenCalledOnce();
  });
});

describe('runExternalReviews', () => {
  beforeEach(() => {
    runAgentTask.mockResolvedValue(undefined);
    runExternalReview.mockResolvedValue(undefined);
  });

  it('runs one external review per read-only candidate findPrsNeedingReview returns', async () => {
    findPrsNeedingReview.mockResolvedValue({
      reviewCandidates: [
        {
          prNumber: 305,
          headRefName: 'someone-else/feature-x',
          headSha: 'abc123',
          baseRefName: 'main',
          threadHistory: [],
          openThreads: [],
          mentions: [],
          canExecute: true,
        },
        {
          prNumber: 306,
          headRefName: 'other/feature-y',
          headSha: 'def456',
          baseRefName: 'main',
          threadHistory: [],
          openThreads: [],
          mentions: [],
          canExecute: true,
        },
      ],
      trustedFixCandidates: [],
      threadMentionCandidates: [],
    });

    await runExternalReviews();

    expect(runExternalReview).toHaveBeenCalledTimes(2);
    expect(runExternalReview).toHaveBeenCalledWith(expect.objectContaining({ prNumber: 305, headSha: 'abc123' }));
    expect(runExternalReview).toHaveBeenCalledWith(expect.objectContaining({ prNumber: 306, headSha: 'def456' }));
    // Commit status keyed to the candidate's known head SHA, no extra `gh pr view`.
    expect(setReviewStatus).toHaveBeenCalledWith(305, 'pending', expect.any(String), { sha: 'abc123' });
    expect(setReviewStatus).toHaveBeenCalledWith(305, 'success', expect.any(String), { sha: 'abc123' });
  });

  it('runs one fix-comments-external agent task per trusted-fix candidate', async () => {
    findPrsNeedingReview.mockResolvedValue({
      reviewCandidates: [],
      trustedFixCandidates: [
        {
          prNumber: 599,
          headRefName: 'feat/cambio-cliente',
          trigger: [{ id: 9, kind: 'issue' as const, body: '/fix-comments', reactionsEyes: 0, authorLogin: 'someone' }],
          openThreads: [],
        },
      ],
      threadMentionCandidates: [],
    });

    await runExternalReviews();

    expect(runAgentTask).toHaveBeenCalledWith(expect.objectContaining({ type: 'fix-comments-external', prNumber: 599, headRefName: 'feat/cambio-cliente' }));
  });

  it('runs at most config.externalReviewConcurrency reviews at once, leaving the other slots to other work', async () => {
    const review = (prNumber: number) => ({
      prNumber,
      headRefName: 'x',
      headSha: `sha${prNumber}`,
      baseRefName: 'main',
      threadHistory: [],
      openThreads: [],
      mentions: [],
      canExecute: true,
    });
    findPrsNeedingReview.mockResolvedValue({
      reviewCandidates: [review(305), review(306)],
      trustedFixCandidates: [
        {
          prNumber: 599,
          headRefName: 'feat/y',
          trigger: [{ id: 9, kind: 'issue' as const, body: '@ronin /fix-comments', reactionsEyes: 0, authorLogin: 'someone' }],
          openThreads: [],
        },
      ],
      threadMentionCandidates: [],
    });
    let reviewsInFlight = 0;
    let maxReviews = 0;
    runExternalReview.mockImplementation(async () => {
      reviewsInFlight++;
      maxReviews = Math.max(maxReviews, reviewsInFlight);
      await new Promise((r) => setTimeout(r, 5));
      reviewsInFlight--;
    });

    await runExternalReviews();

    expect(runExternalReview).toHaveBeenCalledTimes(2);
    expect(maxReviews).toBe(1);
    expect(runAgentTask).toHaveBeenCalledWith(expect.objectContaining({ type: 'fix-comments-external', prNumber: 599 }));
  });

  it('runs one thread-reply-external agent task per thread-mention candidate, and marks each mention 👀 after', async () => {
    const mention = { id: 7, kind: 'review' as const, body: '@ronin aplicá esto', reactionsEyes: 0, authorLogin: 'someone' };
    findPrsNeedingReview.mockResolvedValue({
      reviewCandidates: [],
      trustedFixCandidates: [],
      threadMentionCandidates: [{ prNumber: 600, headRefName: 'feat/z', mentions: [mention] }],
    });

    await runExternalReviews();

    expect(runAgentTask).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'thread-reply-external', prNumber: 600, headRefName: 'feat/z', mentions: [mention] }),
    );
    expect(addReaction).toHaveBeenCalledWith(7, 'review', 'eyes');
  });

  it('leaves a thread mention without 👀 when its run fails, so the next tick retries it', async () => {
    runAgentTask.mockRejectedValue(new Error('boom'));
    findPrsNeedingReview.mockResolvedValue({
      reviewCandidates: [],
      trustedFixCandidates: [],
      threadMentionCandidates: [
        { prNumber: 600, headRefName: 'feat/z', mentions: [{ id: 7, kind: 'review' as const, body: '@ronin x', reactionsEyes: 0, authorLogin: 'someone' }] },
      ],
    });

    await expect(runExternalReviews()).resolves.toBeUndefined();

    expect(addReaction).not.toHaveBeenCalled();
  });

  it('does not throw, and runs nothing, when discovery itself fails', async () => {
    findPrsNeedingReview.mockRejectedValue(new Error('gh exploded'));

    await expect(runExternalReviews()).resolves.toBeUndefined();

    expect(runAgentTask).not.toHaveBeenCalled();
  });

  it('does nothing when there are no candidates of either kind', async () => {
    findPrsNeedingReview.mockResolvedValue({ reviewCandidates: [], trustedFixCandidates: [], threadMentionCandidates: [] });

    await runExternalReviews();

    expect(runAgentTask).not.toHaveBeenCalled();
  });
});

describe('idleCommandJobs', () => {
  it('reads the commands on slice PRs whose issue is not in progress, and only those', async () => {
    findUnprocessedMentions.mockReset().mockResolvedValue([]);
    const prs = [
      { number: 367, headRefName: 'ronin/350/slice-1' },
      { number: 374, headRefName: 'ronin/361/slice-1' },
      { number: 380, headRefName: 'ronin/exploration/2026-10-14' },
    ] as any[];

    const jobs = idleCommandJobs(prs, [{ number: 361 }] as any[]);
    for (const job of jobs) await job.run();

    expect(findUnprocessedMentions.mock.calls).toEqual([[367]]);
    // An event on the PR or on its issue finds this job.
    expect(jobs[0]).toMatchObject({ lock: 'pr-367', resources: ['pr-367', 'issue-350'] });
  });

  it('keeps going when one PR fails', async () => {
    findUnprocessedMentions.mockReset().mockRejectedValueOnce(new Error('gh down')).mockResolvedValue([]);

    const jobs = idleCommandJobs(
      [
        { number: 1, headRefName: 'ronin/10/slice-1' },
        { number: 2, headRefName: 'ronin/11/slice-2' },
      ] as any[],
      [],
    );
    for (const job of jobs) await job.run();

    expect(findUnprocessedMentions.mock.calls).toEqual([[1], [2]]);
  });
});

describe('specRevisionJobs (#241)', () => {
  it('makes one job per spec PR with mentions to answer, draft or not, found by an event on the PR or on its issue', async () => {
    const mention = { id: 9, kind: 'review', body: '@ronin-agent sumá esto', reactionsEyes: 0, authorLogin: 'persona' };
    findUnprocessedMentions.mockReset().mockImplementation(async (n: number) => (n === 1027 ? [mention] : []));
    const prs = [
      { number: 1027, headRefName: 'ronin/1026/spec', isDraft: true },
      { number: 1030, headRefName: 'ronin/1029/spec', isDraft: false },
      { number: 1031, headRefName: 'ronin/1028/slice-1', isDraft: true },
    ] as any[];

    const jobs = await specRevisionJobs(prs);

    expect(findUnprocessedMentions.mock.calls).toEqual([[1027], [1030]]);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ kind: 'revise-spec', lock: 'pr-1027', resources: ['pr-1027', 'issue-1026'] });
  });
});

describe('runIssueStep', () => {
  const issue = { number: 350, title: 't', url: 'u', labels: ['ronin', 'ronin:attempts-3'] };

  beforeEach(() => {
    resetAttemptCount.mockReset().mockResolvedValue(undefined);
    isTransientGhError.mockReset().mockReturnValue(false);
    incrementAttemptCount.mockReset().mockResolvedValue(1);
    setIssueState.mockReset().mockResolvedValue(undefined);
  });

  it('resets the error counter when the step goes through', async () => {
    await runIssueStep(issue, async () => {});
    expect(resetAttemptCount).toHaveBeenCalledWith(350, 3);
  });

  it('leaves an issue without a counter alone', async () => {
    await runIssueStep({ ...issue, labels: ['ronin'] }, async () => {});
    expect(resetAttemptCount).not.toHaveBeenCalled();
  });

  it('does not count a transient GitHub error, nor block on it', async () => {
    isTransientGhError.mockReturnValue(true);
    await runIssueStep(issue, async () => {
      throw new Error('Command failed: gh issue view 350\nHTTP 500: 500 Internal Server Error');
    });
    expect(incrementAttemptCount).not.toHaveBeenCalled();
    expect(setIssueState).not.toHaveBeenCalled();
    expect(resetAttemptCount).not.toHaveBeenCalled();
  });

  it('still counts any other error', async () => {
    await runIssueStep(issue, async () => {
      throw new Error('claude exited with code 1');
    });
    expect(incrementAttemptCount).toHaveBeenCalledWith(350);
  });
});

describe('adoptSpecOrigin — the issue a /spec came from', () => {
  it("keeps the person's description and adds the spec's links at the end, managed by ronin", async () => {
    getIssueBody.mockResolvedValueOnce('Quiero guardar varias direcciones.\n');
    const issue = await adoptSpecOrigin(300, ['docs/ronin/specs/2026-10-23-direcciones-design.md']);
    expect(issue).toEqual({ number: 300, url: 'https://github.com/contoso/contoso/issues/300' });
    expect(setIssueBody).toHaveBeenCalledWith(
      300,
      'Quiero guardar varias direcciones.\n\n## Spec\n\n- [docs/ronin/specs/2026-10-23-direcciones-design.md](https://github.com/contoso/contoso/blob/main/docs/ronin/specs/2026-10-23-direcciones-design.md)\n',
    );
    expect(addIssueLabel).toHaveBeenCalledWith(300, 'ronin');
  });
});

// #508: without quota nothing starts and nothing counts; a run the limit
// cuts waits the same way.
describe('without Claude quota', () => {
  const out = () => new AgentQuotaError('sin cuota', { resetAt: '2099-01-01T05:00:00.000Z', gated: true });
  const cut = () => new AgentQuotaError('limit', { resetAt: '2099-01-01T05:00:00.000Z' });
  const failingBottom = () =>
    pr({ number: 229, sliceIndex: 0, baseRefName: 'main', headRefName: 'ronin/228/slice-1', checksPassing: false, checksPending: false });

  it('fix-e2e neither counts the attempt nor the failure, and waits', async () => {
    gate.wait = out();

    const stillInProgress = await processSlicePr(issue(), failingBottom(), true);

    expect(stillInProgress).toBe(true);
    expect(incrementAttemptCount).not.toHaveBeenCalled();
    expect(recordFailureSignature).not.toHaveBeenCalled();
    expect(runAgentTask).not.toHaveBeenCalled();
    expect(quotaWaits).toEqual([[228, gate.wait, 229]]);
  });

  it('fix-review counts no attempt while the quota is out (bug 2)', async () => {
    gate.wait = out();

    const stillInProgress = await processSlicePr(issue(), pr({ reviewDecision: 'CHANGES_REQUESTED' }), false);

    expect(stillInProgress).toBe(true);
    expect(incrementAttemptCount).not.toHaveBeenCalled();
    expect(runAgentTask).not.toHaveBeenCalled();
  });

  it('fix-review takes back the attempt when the limit cuts its run', async () => {
    runAgentTask.mockRejectedValueOnce(cut());
    decrementAttemptCount.mockResolvedValue(undefined);

    await expect(processSlicePr(issue(), pr({ reviewDecision: 'CHANGES_REQUESTED' }), false)).rejects.toBeInstanceOf(AgentQuotaError);

    expect(incrementAttemptCount).toHaveBeenCalledWith(230);
    expect(decrementAttemptCount).toHaveBeenCalledWith(230);
    expect(quotaWaits).toEqual([[228, expect.any(AgentQuotaError), 230]]);
  });

  it('an issue step counts no attempt and does not block: the work waits, blocked only in the model', async () => {
    const error = cut();

    await runIssueStep(issue(), async () => {
      throw error;
    });

    expect(incrementAttemptCount).not.toHaveBeenCalled();
    expect(notifyBlocker).not.toHaveBeenCalled();
    expect(quotaWaits).toEqual([[228, error]]);
  });

  it('the internal review is no failure: the slice goes on and auto-merge is not swept (bug 3)', async () => {
    internalReviewDue.mockResolvedValue(true);
    runInternalReview.mockRejectedValueOnce(out());

    try {
      const stillInProgress = await processSlicePr(issue(), pr({ number: 229, sliceIndex: 0, baseRefName: 'main', checksPassing: true }), true);

      expect(stillInProgress).toBe(true);
      expect(sweepAutoMerge).not.toHaveBeenCalled();
      expect(setIssueState).not.toHaveBeenCalled();
      expect(quotaWaits).toEqual([[228, expect.any(AgentQuotaError), 229]]);
    } finally {
      internalReviewDue.mockResolvedValue(false);
    }
  });

  it('a mention on a ronin PR leaves a pending status with the reset, not an error', async () => {
    findUnprocessedMentions.mockResolvedValue([{ id: 9, kind: 'issue', body: '@ronin ¿por qué?', reactionsEyes: 0, authorLogin: 'ana' }]);
    gate.wait = out();

    await processSlicePr(issue(), pr({ checksPending: true }), false);

    expect(runAgentTask).not.toHaveBeenCalled();
    expect(setReviewStatus).not.toHaveBeenCalledWith(230, 'error', expect.anything());
    expect(gate.posted[0]).toEqual([230, gate.wait, { sha: 'head230' }]);
    expect(addReaction).not.toHaveBeenCalled();
  });

  it("an external review stays pending, never red, and doesn't record the SHA", async () => {
    const candidate = {
      prNumber: 305,
      headRefName: 'someone-else/feature-x',
      headSha: 'abc123',
      baseRefName: 'main',
      threadHistory: [],
      openThreads: [],
      mentions: [],
      canExecute: true,
    };
    gate.wait = out();

    await processExternalReviewCandidate(candidate);
    gate.wait = null;
    runExternalReview.mockRejectedValueOnce(cut());
    await processExternalReviewCandidate(candidate);

    expect(runExternalReview).toHaveBeenCalledTimes(1);
    expect(setReviewStatus).not.toHaveBeenCalledWith(305, 'error', expect.anything(), expect.anything());
    expect(gate.posted.map((args) => args[0])).toEqual([305, 305]);
    expect(setLastReviewedSha).not.toHaveBeenCalled();
  });

  it('a /spike is left for a later pass, not answered as failed', async () => {
    runAgentTask.mockRejectedValueOnce(out());
    const candidate = {
      issueNumber: 571,
      appName: 'backoffice',
      instruction: 'mirá el login',
      trigger: [{ id: 7, kind: 'issue' as const, body: '@ronin /spike backoffice mirá el login', reactionsEyes: 0, authorLogin: 'someone' }],
    };

    await processSpikeCandidate(candidate);

    expect(addReaction).not.toHaveBeenCalled();
  });

  it("a spec isn't merged while the quota is out: it waits ready", async () => {
    listAssignedSpecPrs.mockResolvedValueOnce([{ number: 40, isDraft: false, headRefName: 'spec/x' }]);
    gate.wait = out();

    const started = await discoverAssignedSpecs();

    expect(started).toEqual([]);
    expect(setPrState).not.toHaveBeenCalled();
  });

  it('a spec issue whose plan the limit cut is planned again, not blocked for an empty checklist (bug 1)', async () => {
    getSlices.mockResolvedValue([]);
    nextUnstartedSlice.mockResolvedValue(null);
    getIssueBody.mockResolvedValueOnce('Para hacer.\n\n## Spec\n\n- [docs/specs/x.md](https://github.com/contoso/contoso/blob/main/docs/specs/x.md)\n');

    await processIssue(issue({ title: 'Guardar direcciones' }), []);

    expect(runAgentTask).toHaveBeenCalledWith(expect.objectContaining({ type: 'plan', issueNumber: 228 }));
    expect(notifyBlocker).not.toHaveBeenCalled();
    expect(setIssueState).not.toHaveBeenCalledWith(228, 'blocked');
    expect(removeWorktree).toHaveBeenCalledWith('ronin/228/plan');
  });

  it('a direct issue with an empty checklist still blocks', async () => {
    getSlices.mockResolvedValue([]);
    nextUnstartedSlice.mockResolvedValue(null);

    await processIssue(issue({ labels: ['ronin:issue-fix'] }), []);

    expect(runAgentTask).not.toHaveBeenCalled();
    expect(setIssueState).toHaveBeenCalledWith(228, 'blocked');
  });

  it("with reflect, a block is the model's: ronin:blocked goes out as its reflection", async () => {
    getSlices.mockResolvedValue([]);
    nextUnstartedSlice.mockResolvedValue(null);
    model.reflect = true;

    await processIssue(issue({ labels: ['ronin:issue-fix'] }), []);

    expect(notifyBlocker).toHaveBeenCalled();
    expect(model.writes).toEqual(expect.arrayContaining(['blocked 228']));
    expect(model.writes).not.toContain('state 228 blocked');
    expect(setIssueState).not.toHaveBeenCalled();
  });
});

describe('specPathsOf', () => {
  it('reads the spec files its issue links to, on any base branch', () => {
    const body =
      '- [docs/specs/a.md](https://github.com/contoso/contoso/blob/develop/docs/specs/a.md)\n- [b](https://github.com/otra/cosa/blob/main/b.md)\n- [plans/a.md](https://github.com/contoso/contoso/blob/develop/plans/a.md)';

    expect(specPathsOf(body)).toEqual(['docs/specs/a.md', 'plans/a.md']);
    expect(specPathsOf('Sin spec.')).toEqual([]);
  });
});

// #508: what a person waits on goes first, in the pool and for the slots.
describe('the order of the pool', () => {
  const review = {
    prNumber: 41,
    headRefName: 'feature',
    headSha: 'sha41',
    baseRefName: 'main',
    threadHistory: [],
    openThreads: [],
    mentions: [],
    canExecute: true,
  };

  beforeEach(() => {
    activeRepo.mockReturnValue({ productRepo: 'acme/product' });
    slotTurns.length = 0;
    runExternalReview.mockResolvedValue(undefined);
    listTrackingIssues.mockResolvedValue([issue()]);
    findPrsNeedingReview.mockResolvedValue({ reviewCandidates: [review], trustedFixCandidates: [], threadMentionCandidates: [] });
  });

  it("puts someone else's PR review ahead of an issue's new work", async () => {
    listAllOpenRoninPrs.mockResolvedValue([]);

    await runScoped({ flows: ['issues', 'review'], resources: ['issue-228', 'pr-41'] });

    expect(slotTurns).toEqual([
      ['external-review', 30],
      ['issue', 20],
    ]);
  });

  it('puts an issue whose PR has changes requested first', async () => {
    listAllOpenRoninPrs.mockResolvedValue([
      pr({ number: 229, sliceIndex: 0, headRefName: 'ronin/228/slice-1', baseRefName: 'main', reviewDecision: 'CHANGES_REQUESTED' }),
    ]);

    await runScoped({ flows: ['issues', 'review'], resources: ['issue-228', 'pr-41'] });

    expect(slotTurns).toEqual([
      ['issue', 40],
      ['external-review', 30],
    ]);
  });
});

describe('planIssue — the planner deciding and acting (#501, decide: true)', () => {
  const KEY = 'contoso/contoso#230';
  const planned = (actions: unknown[], changes: unknown[] = []) => ({
    workId: 'w1',
    numbers: new Map([[KEY, 230]]),
    snapshot: { origin: 'assigned', stackPrs: false, hasSpec: false, tasks: [], changes, rootBranch: 'main', quota: true },
    actions,
  });

  it('records the stack and answers its mentions before deciding, then starts the slice the planner names', async () => {
    planWork.mockResolvedValue(planned([{ kind: 'start_task', position: 2 }]));
    getSlices.mockResolvedValue([
      { index: 0, title: 'Slice 1', checked: true, prNumber: 229 },
      { index: 1, title: 'Fix — el total', checked: false, prNumber: null },
    ]);
    runAgentTask.mockResolvedValue('Abrí el PR');

    await planIssue(issue({ labels: ['ronin:issue-fix'] }), [pr({ number: 230, sliceIndex: 0, headRefName: 'ronin/228/slice-1', baseRefName: 'main' })]);

    expect(recordSlicePr).toHaveBeenCalledWith(228, 0, 230);
    expect(findUnprocessedMentions).toHaveBeenCalledWith(230);
    expect(findUnprocessedMentions.mock.invocationCallOrder[0]).toBeLessThan(planWork.mock.invocationCallOrder[0]);
    expect(runAgentTask).toHaveBeenCalledWith(expect.objectContaining({ type: 'fix-issue', sliceIndex: 1, sliceTitle: 'Fix — el total' }));
  });

  describe('without orders in comments (§8 step 4)', () => {
    beforeEach(() => {
      orders.on = false;
    });

    afterEach(() => {
      orders.on = true;
    });

    it('only answers the mentions on GitHub before deciding, and reads what was asked from the tablero', async () => {
      planWork.mockResolvedValue(planned([{ kind: 'wait', reason: 'review', change: KEY }]));

      await planIssue(issue(), [pr({ number: 230, sliceIndex: 0, headRefName: 'ronin/228/slice-1', baseRefName: 'main' })]);

      expect(answerPrMentions).toHaveBeenCalledWith(230);
      expect(findUnprocessedMentions).not.toHaveBeenCalled();
      expect(planWork).toHaveBeenCalledWith({ opts: { requests: true } }, 228);
    });

    it('answers what the planner says, then decides again without the requests and does what it says', async () => {
      planWork.mockResolvedValueOnce(planned([{ kind: 'answer', change: KEY }])).mockResolvedValueOnce(planned([{ kind: 'internal_review', change: KEY }]));
      // A comment, as the tablero's need the database to be taken.
      const asked = { id: 9, kind: 'issue', body: 'Que redondee', reactionsEyes: 0, authorLogin: 'ana' };
      findUnprocessedMentions.mockResolvedValue([asked]);
      runAgentTask.mockResolvedValue('Listo');

      await planIssue(issue(), [pr({ number: 230, sliceIndex: 0, headRefName: 'ronin/228/slice-1', baseRefName: 'main' })]);

      expect(runAgentTask).toHaveBeenCalledWith(expect.objectContaining({ type: 'review-request', prNumber: 230, mentions: [asked] }));
      expect(planWork).toHaveBeenLastCalledWith({ opts: { requests: false } }, 228);
      expect(planWork).toHaveBeenCalledTimes(2);
      expect(runInternalReview).toHaveBeenCalled();
    });
  });

  it('blocks a fix-issue that asks for more, the notice first so the block has its reason', async () => {
    planWork.mockResolvedValue(planned([{ kind: 'start_task', position: 1 }]));
    getSlices.mockResolvedValue([{ index: 0, title: 'Fix — el total', checked: false, prNumber: null }]);
    runAgentTask.mockResolvedValue('Pregunté en el issue.\nRONIN_STATUS: needs-info');

    await planIssue(issue({ labels: ['ronin:issue-fix'] }), []);

    expect(notifyBlocker).toHaveBeenCalledWith(expect.objectContaining({ reason: 'ronin necesita información para seguir con este issue' }));
    expect(setIssueState).toHaveBeenCalledWith(228, 'blocked');
    expect(notifyBlocker.mock.invocationCallOrder[0]).toBeLessThan(setIssueState.mock.invocationCallOrder[0]);
  });

  it("blocks in the tick's words, after counting the attempt that went over", async () => {
    planWork.mockResolvedValue(planned([{ kind: 'block', reason: 'review_not_converging', change: KEY, count: 'attempts' }]));

    await planIssue(issue(), [pr({ number: 230, sliceIndex: 0, headRefName: 'ronin/228/slice-1', baseRefName: 'main' })]);

    expect(incrementAttemptCount).toHaveBeenCalledWith(230);
    expect(notifyBlocker).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'Feedback de review sin converger tras el límite de intentos', excerpt: 'PR #230' }),
    );
    expect(setIssueState).toHaveBeenCalledWith(228, 'blocked');
    expect(incrementAttemptCount.mock.invocationCallOrder[0]).toBeLessThan(notifyBlocker.mock.invocationCallOrder[0]);
  });

  it('runs fix-e2e counting the attempt and the failure, and takes both back when the quota cut it', async () => {
    planWork.mockResolvedValue(planned([{ kind: 'fix_checks', change: KEY, signature: 'abc' }]));
    runAgentTask.mockRejectedValue(new AgentQuotaError('sin cuota'));

    const run = planIssue(issue(), [pr({ number: 230, sliceIndex: 0, headRefName: 'ronin/228/slice-1', baseRefName: 'main' })]);

    await expect(run).rejects.toBeInstanceOf(AgentQuotaError);
    expect(runAgentTask).toHaveBeenCalledWith(expect.objectContaining({ type: 'fix-e2e', prNumber: 230 }));
    expect(recordFailureSignature).toHaveBeenCalledWith(230, 'abc');
    expect(decrementAttemptCount).toHaveBeenCalledWith(230);
    expect(forgetFailureSignature).toHaveBeenCalledWith(230, 'abc');
    expect(quotaWaits).toEqual([[228, expect.any(AgentQuotaError), 230]]);
  });

  it("writes in the model the planner's wait for the quota, on the PR it names", async () => {
    planWork.mockResolvedValue(planned([{ kind: 'wait', reason: 'quota', change: KEY }]));
    gate.wait = new AgentQuotaError('sin cuota', { resetAt: '2099-01-01T05:00:00.000Z', gated: true });

    await planIssue(issue(), [pr({ number: 230, sliceIndex: 0, headRefName: 'ronin/228/slice-1', baseRefName: 'main' })]);

    expect(runAgentTask).not.toHaveBeenCalled();
    expect(quotaWaits).toEqual([[228, gate.wait, 230]]);
  });

  it('finishes the work: done first, then closes the issue', async () => {
    planWork.mockResolvedValue(planned([{ kind: 'finish' }]));

    await planIssue(issue(), []);

    expect(setIssueState).toHaveBeenCalledWith(228, 'done');
    expect(closeIssueCompleted).toHaveBeenCalledWith(228);
  });

  it('does nothing with an issue the model does not have yet', async () => {
    planWork.mockResolvedValue(null);

    await planIssue(issue(), []);

    expect(runAgentTask).not.toHaveBeenCalled();
    expect(setIssueState).not.toHaveBeenCalled();
  });
});
