import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { StackedPr, TickWork, TrackingIssue } from '@domains/model/types.js';
import { HELP_FOOTER_MARKER } from '@platform/integrations/contract/change-body.js';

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
    retargetRetryLimit: 3,
    worktreeBaseRef: 'origin/main',
    githubLogin: 'ronin',
    githubWebUrl: 'https://github.com',
    runnerId: 'runner-1',
    issueErrorRetryLimit: 3,
    // Needed by runJobs — with an undefined limit the pool starts nothing
    // and silently no-ops.
    tickConcurrency: 3,
    externalReviewConcurrency: 1,
  },
  concurrencyFor: () => 3,
}));

// The repo is there: each pass doesn't clone it (#688, git/clone.ts).
vi.mock('@platform/git/clone.js', () => ({ ensureCloned: async () => true }));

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
  pinResources: async () => {},
  unpinResources: async () => {},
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

// The work's tasks as the model has them (B3): modelWrites().slices.
const getSlices = vi.fn();

const addReaction = vi.fn();
const setReviewStatus = vi.fn();

// The repo's pull requests and issues through its integrations (#970,
// repo-code.ts and repo-issues.ts, tested with the fake on their own).
const openRoninPrs = vi.fn(async (): Promise<unknown[]> => []);
const readPrStatus = vi.fn();
const retargetDependents = vi.fn();
const setPrBody = vi.fn();
const setRoninStatus = vi.fn();
const failedChecksOf = vi.fn();
const othersOpenThreads = vi.fn();
const mergeSpecPr = vi.fn();
const issueBody = vi.fn(async (..._args: unknown[]) => '');
const setIssueBody = vi.fn(async (..._args: unknown[]) => {});
const repoIssueComments = vi.fn();
vi.mock('@domains/model/repo-code.js', () => ({
  openRoninPrs: () => openRoninPrs(),
  readPrStatus: (...args: unknown[]) => readPrStatus(...args),
  retargetDependents: (...args: unknown[]) => retargetDependents(...args),
  setPrBody: (...args: unknown[]) => setPrBody(...args),
  setRoninStatus: (...args: unknown[]) => setRoninStatus(...args),
  failedChecksOf: (...args: unknown[]) => failedChecksOf(...args),
  othersOpenThreads: (...args: unknown[]) => othersOpenThreads(...args),
  mergeSpecPr: (...args: unknown[]) => mergeSpecPr(...args),
  markPrReady: async () => {},
  commentOnPr: async () => {},
}));
vi.mock('@domains/model/repo-issues.js', () => ({
  readRepoIssue: async (n: number) => ({ body: await issueBody(n) }),
  setRepoIssueBody: (...args: unknown[]) => setIssueBody(...args),
  repoIssueComments: (...args: unknown[]) => repoIssueComments(...args),
}));
const readSpecPrs = vi.fn(async (..._args: unknown[]): Promise<unknown[]> => []);
const specPathsOfPr = vi.fn();
// The spec's file on the main branch, without git.
vi.mock('@domains/spec/spec-content.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchOriginMain: async () => {},
  readSpecFile: async () => '# El total',
}));
// No spec of the specs git (#1141): the issues' specs are in the repo.
vi.mock('@domains/spec/approve.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  approvedSpecOf: async () => null,
  approvedWaiting: async () => [],
}));
vi.mock('@domains/spec/start.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readSpecPrs: (...args: unknown[]) => readSpecPrs(...args),
  specPathsOfPr: (...args: unknown[]) => specPathsOfPr(...args),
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
  getOwnApprovals: async () => ({}),
  labelsImported: async () => true,
  markLabelsImported: vi.fn(),
}));

// The spec PRs handed to ronin, and their state, in the model (#970).
const specFlags = vi.hoisted(() => new Map<number, string>());
const setSpecPrState = vi.fn(async (_db: unknown, _repo: string, pr: number, state: string | null) => {
  if (state) specFlags.set(pr, state);
  else specFlags.delete(pr);
});
vi.mock('@domains/model/pr-flags.js', () => ({
  specPrStates: async () => new Map(specFlags),
  setSpecPrState: (...args: [unknown, string, number, string | null]) => setSpecPrState(...args),
  importSpecStates: vi.fn(),
  specTaken: (state: string | undefined) => state === 'in-progress' || state === 'blocked' || state === 'done',
}));

const worktreeDirFor = vi.fn();
const removeWorktree = vi.fn();
vi.mock('@platform/git/worktree.js', () => ({
  worktreeDirFor: (...args: unknown[]) => worktreeDirFor(...args),
  removeWorktree: (...args: unknown[]) => removeWorktree(...args),
}));

// Where a plan's or a spike's run left its checkout (#996).
const removeBranchCheckout = vi.fn();
vi.mock('@platform/agents/branch-checkout.js', () => ({
  removeBranchCheckout: (...args: unknown[]) => removeBranchCheckout(...args),
}));

// What was asked from the tablero on a PR (#446), by its number.
const tableroMentions = vi.fn();
vi.mock('@platform/commands/mentions.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  tableroMentions: (_repo: string, number: number) => tableroMentions(number),
}));

const runExternalReview = vi.fn();
vi.mock('@domains/review/publish.js', () => ({ runExternalReview }));
// The review's statuses go through the code integration (#970, domains/review/code.ts).
vi.mock('@domains/review/code.js', () => ({ setReviewStatus: (...args: unknown[]) => setReviewStatus(...args) }));
const sweepAutoMerge = vi.fn(async () => {});
vi.mock('@domains/develop/auto-merge.js', async (importOriginal) => ({ ...(await importOriginal<object>()), sweepAutoMerge: () => sweepAutoMerge() }));
// Done for every head unless a test says otherwise (#194).
const internalReviewDue = vi.fn(async () => false);
const runInternalReview = vi.fn();
vi.mock('@domains/review/internal.js', () => ({
  internalReviewDue: (...args: unknown[]) => internalReviewDue(...(args as [])),
  runInternalReview: (...args: unknown[]) => runInternalReview(...args),
}));
// ronin's PR still open after its internal review: its presentation is asked for.
const presentOwnPr = vi.fn(async () => {});
vi.mock('@domains/review/present/own.js', () => ({ presentOwnPr: (...args: unknown[]) => presentOwnPr(...(args as [])) }));
// The general comments and the reviews' text of ronin's PR (#1080).
const ownPrGeneralComments = vi.fn(async (..._args: unknown[]): Promise<unknown[]> => []);
vi.mock('@domains/review/general.js', () => ({ ownPrGeneralComments: (...args: unknown[]) => ownPrGeneralComments(...args) }));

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
// What's waiting from the dashboard, by PR (personal mode's adjustments).
const waiting = vi.hoisted(() => ({ numbers: [] as number[], claims: true }));
vi.mock('@platform/commands/store.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  waitingNumbers: async () => waiting.numbers,
  // Whether this process takes a request from the tablero, or another has it.
  claimCommand: async () => waiting.claims,
  finishCommand: async () => {},
}));
vi.mock('@domains/review/external.js', () => ({
  findPrsNeedingReview: (...args: unknown[]) => findPrsNeedingReview(...args),
}));

const findIssuesNeedingSpike = vi.fn();
vi.mock('@domains/develop/spike.js', () => ({
  findIssuesNeedingSpike: (...args: unknown[]) => findIssuesNeedingSpike(...args),
}));

// The planner deciding (#501, decide: true): what it decides comes from the test.
const planWork = vi.fn();
// The model's writes (#501, plan B, B2c): each one, as `name args…`, and
// what the counters answer; the waits for the quota apart.
const quotaWaits = vi.hoisted(() => [] as unknown[][]);
const model = vi.hoisted(() => ({ writes: [] as string[], attempts: 1, claimed: true, fail: null as Error | null }));
vi.mock('@domains/model/writes.js', () => ({
  modelWrites: () =>
    new Proxy(
      {},
      {
        get: (_, name) =>
          name === 'then'
            ? undefined
            : async (...args: unknown[]) => {
                if (name === 'slices') return getSlices(...args);
                // The work whose change a spec PR is (B7c), when a test says.
                if (name === 'workOfChange') return (model as { workOfChange?: unknown }).workOfChange ?? null;
                // An open block that stops the planner (B6d), when a test says.
                if (name === 'stopped') return (model as { stopped?: string }).stopped ?? null;
                // The work's technical proposal (#839), when a test says.
                if (name === 'technical') return (model as { technical?: unknown }).technical ?? null;
                // The work's pause (#973), when a test says.
                if (name === 'paused') return (model as { paused?: unknown }).paused ?? null;
                // The work and its conversation, when a test says (its body: a Linear issue's spec links).
                if (name === 'conversation') return (model as { conversation?: unknown }).conversation ?? { work: { body: '' }, messages: [] };
                if (model.fail) throw model.fail;
                // One write that fails, and the rest go through.
                const once = (model as { failOnce?: Error | null }).failOnce;
                if (once) {
                  (model as { failOnce?: Error | null }).failOnce = null;
                  throw once;
                }
                if (name === 'quotaWait') quotaWaits.push(args);
                model.writes.push([String(name), ...args.filter((a) => typeof a !== 'function')].join(' '));
                if (name === 'claim') return model.claimed;
                if (name === 'countAttempt') return model.attempts;
                // The work a merge finished (finishMerged), when a test says.
                if (name === 'finishMerged') return (model as { finishedWork?: string }).finishedWork ?? null;
                if (name === 'countChangeAttempt') return Math.max(0, args[2] as number);
                return undefined;
              },
      },
    ),
}));
vi.mock('@domains/develop/planner/planner.js', () => ({ planWork: (...args: unknown[]) => planWork(...args) }));
// What came of a merged change, for the autonomy (#739).
const noteMergedChange = vi.hoisted(() => vi.fn(async () => null));
vi.mock('@domains/develop/autonomy/outcomes.js', () => ({ noteMergedChange }));
const changeAutonomyStep = vi.hoisted(() => vi.fn(async () => 'none'));
const settleShadowOnMerge = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@domains/develop/autonomy/changes.js', () => ({ changeAutonomyStep, settleShadowOnMerge }));
// The model's side of the ingest (#501, §8 step 3); the database is there only when a test says.
const ingest = vi.hoisted(() => ({
  db: null as object | null,
  closedOutside: [] as number[],
  finished: [] as number[],
  // The works in progress in the model, and what the tracker says of each (#501, B2b).
  working: [] as Array<{
    workId: string;
    number: number;
    ref: { connectionId: string; kind: 'work'; id: string };
    key: string;
    url: string | null;
    connectionId: string;
    title: string;
    body: string | null;
    origin: string;
    options: Record<string, unknown>;
    attempts: number;
  }>,
  closedInTracker: [] as number[],
  tracked: [] as string[],
  // The works delegated to ronin, waiting to start (#838).
  delegated: [] as Array<Pick<TickWork, 'number' | 'title'> & Partial<TickWork>>,
}));
vi.mock('@platform/db/db.js', () => ({ getDb: () => ingest.db }));
// Nothing staged to publish after a slice's run (#1220): publish.test.ts has it.
vi.mock('./steps/publish.js', () => ({ publishWork: async () => true }));
// The spec's work in the model (#838).
const trackers = vi.hoisted(() => ({
  adoptRepoIssue: vi.fn(async (..._args: unknown[]) => true),
  repoTracker: vi.fn(async (..._args: unknown[]) => ({ db: {}, connectionId: 'c1', integration: 'github', issues: {} }) as unknown),
  createTrackerWork: vi.fn(async (..._args: unknown[]) => ({}) as unknown),
}));
vi.mock('@domains/model/tracker-work.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/model/tracker-work.js')>()),
  adoptRepoIssue: (...args: unknown[]) => trackers.adoptRepoIssue(...args),
  repoTracker: (...args: unknown[]) => trackers.repoTracker(...args),
  createTrackerWork: (...args: unknown[]) => trackers.createTrackerWork(...args),
}));
// The workspace's integrations (#501): ready, unless a test says what's missing.
const integrations = vi.hoisted(() => ({ missing: [] as string[] }));
vi.mock('@platform/integrations/registry/credentials.js', () => ({
  readiness: async () => ({ ready: integrations.missing.length === 0, missing: integrations.missing }),
}));
vi.mock('@domains/model/ingest.js', () => ({
  closedOutsideIssues: async () =>
    ingest.closedOutside.map((n) => ({
      workId: `w${n}`,
      number: n,
      ref: { connectionId: 'c1', kind: 'work', id: `x/y#${n}` },
      key: `x/y#${n}`,
      title: '',
      url: null,
    })),
  finishClosedOutside: async (_db: unknown, _repo: string, number: number) => (ingest.finished.push(number), true),
  ingestTracker: async () => ({ read: 0, applied: 0 }),
  // What the tick found closed in the tracker, by its issue there.
  applyTracked: async (_db: unknown, _repo: string, ext: { ref: { id: string } }) => (ingest.tracked.push(ext.ref.id), true),
  issuesConnectionsOf: async () => [],
  workingIssues: async () => new Set(ingest.working.map((w) => w.number)),
  workingWorks: async () => ingest.working,
  delegatedIssues: async () => ingest.delegated,
}));
// The outbox's writes sent right then (finishMergedWorks): the works they were about.
const outbox = vi.hoisted(() => ({ dispatched: [] as string[] }));
vi.mock('@domains/model/outbox/outbox.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  dispatchOutbox: async (_db: unknown, opts: { concerns?: { id: string } }) => {
    outbox.dispatched.push(opts.concerns?.id ?? '*');
    return { sent: 1, retried: 0, failed: 0, expired: 0, lost: 0 };
  },
}));
vi.mock('@platform/integrations/registry/registry.js', () => ({
  connectionRegistry: () => ({
    resolve: async () => ({
      get: async (ref: { id: string }) => {
        const work = ingest.working.find((w) => w.ref.id === ref.id)!;
        return { ref, title: work.title, body: work.body ?? '', url: work.url, status: ingest.closedInTracker.includes(work.number) ? 'closed' : 'open' };
      },
    }),
  }),
}));
vi.mock('./planner-deps.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  plannerDeps: (_hasSpec: unknown, opts: unknown) => ({ opts }),
}));

const {
  planIssue,
  trackingIssueOf,
  discoverAssignedSpecs,
  trackSpec,
  specPathsOf,
  specPathsOfIssue,
  runScoped,
  runIssueStep,
  finishClosedIssues,
  finishMergedWorks,
  adoptSpecOrigin,
  primarySpecPath,
  agentTaskFor,
  needsMoreInfo,
  discoverDelegatedIssues,
  processExternalReviewCandidate,
  processTrustedFixCandidate,
  askedExternalJobs,
  runExternalReviews,
  processSpikeCandidate,
  renderTrackingIssueBody,
  cycleFirst,
} = await import('./tick.js');
const { AgentQuotaError } = await import('@platform/agents/errors.js');

// A work in progress in the model, as workingWorks gives it (#501, B2b).
function workOf(number: number, overrides: Partial<(typeof ingest.working)[number]> = {}) {
  return {
    workId: `w${number}`,
    number,
    ref: { connectionId: 'c1', kind: 'work' as const, id: `x/y#${number}` },
    key: `x/y#${number}`,
    url: `https://github.com/x/y/issues/${number}`,
    connectionId: 'c1',
    title: 'Test issue',
    body: '',
    origin: 'assigned',
    options: {},
    attempts: 0,
    ...overrides,
  };
}

function issue(overrides: Partial<TrackingIssue> = {}): TrackingIssue {
  return { number: 228, title: 'Test issue', url: 'https://github.com/x/y/issues/228', direct: false, attempts: 0, ...overrides };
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
  Object.assign(model, { writes: [], attempts: 1, claimed: true, fail: null, failOnce: null });
  Object.assign(model, { reflect: false, written: true, writes: [], technical: null, paused: null });
  setPrBody.mockResolvedValue(undefined);
  repoIssueComments.mockResolvedValue([]);
  tableroMentions.mockResolvedValue([]);
  othersOpenThreads.mockResolvedValue([]);
  worktreeDirFor.mockReturnValue('/tmp/worktree');
  failedChecksOf.mockResolvedValue([{ name: 'CI', log: '##[error]boom' }]);
  recordFailureSignature.mockResolvedValue(1);
  changesRequestedOnHead.mockResolvedValue(true);
  existsSync.mockReturnValue(true);
  getSlices.mockResolvedValue([]);
  ingest.delegated = [];
  setLastReviewedSha.mockResolvedValue(undefined);
  removeWorktree.mockResolvedValue(undefined);
  removeBranchCheckout.mockResolvedValue(undefined);
  activeRepo.mockReturnValue({ productRepo: 'contoso/contoso', productRepoPath: '/tmp/repo', worktreeBasePath: '/tmp/worktrees' });
  readFile.mockResolvedValue('body\n{{spec_links}}\n');
});

describe('cycleFirst', () => {
  const issues = [issue({ number: 1 }), issue({ number: 2 }), issue({ number: 3 }), issue({ number: 4 })];

  it("puts the current cycle's issues first, each group in its order", async () => {
    linearKey.mockReturnValue('lin_api_x');
    currentCycle.mockResolvedValue({ number: 17, issues: [{ githubNumber: 4 }, { githubNumber: 2 }, { id: 'ENG-9' }] });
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

describe('finishClosedIssues — the works whose issue was closed outside', () => {
  const slice = (index: number, checked: boolean, prNumber: number | null) => ({ index, title: `Slice ${index + 1}`, checked, prNumber });

  beforeEach(() => {
    Object.assign(ingest, { db: {}, closedOutside: [228, 240], finished: [] });
  });

  afterEach(() => {
    ingest.db = null;
  });

  it('finishes them once no PR of theirs is open, from the model', async () => {
    getSlices.mockImplementation(async (n: number) => (n === 228 ? [slice(0, true, 229)] : [slice(0, false, 241)]));

    await finishClosedIssues([pr({ number: 241 })]);

    expect(ingest.finished).toEqual([228]);
    expect(model.writes).toEqual([]);
  });

  it('finishes one closed by hand with a slice never merged and no PR open, its PR noted closed in the model (#838)', async () => {
    ingest.closedOutside = [228];
    getSlices.mockResolvedValue([slice(0, true, 229), slice(1, false, 230), slice(2, false, null)]);
    readPrStatus.mockResolvedValue(pr({ number: 230, state: 'CLOSED' }));

    await finishClosedIssues([]);

    expect(ingest.finished).toEqual([228]);
    expect(model.writes).toContain('sliceClosed 228 230');
  });
});

describe('finishMergedWorks — the works a merge just finished', () => {
  const slice = (index: number, checked: boolean, prNumber: number | null) => ({ index, title: `Slice ${index + 1}`, checked, prNumber });

  beforeEach(() => {
    Object.assign(ingest, { db: {}, working: [workOf(228), workOf(240), workOf(250)] });
    Object.assign(model, { finishedWork: 'w228' });
    outbox.dispatched = [];
    getSlices.mockResolvedValue([slice(0, false, 229)]);
    readPrStatus.mockResolvedValue(pr({ number: 229, state: 'MERGED', headRefName: 'ronin/228/slice-1', baseRefName: 'main' }));
  });

  afterEach(() => {
    Object.assign(ingest, { db: null, working: [] });
    delete (model as { finishedWork?: string }).finishedWork;
  });

  it("finishes the merged PR's work right then and sends what the tracker shows of it", async () => {
    await finishMergedWorks([229], []);

    expect(model.writes).toEqual(['sliceMerged 228 0 229', 'finishMerged 228']);
    expect(outbox.dispatched).toEqual(['w228']);
  });

  it('notes what came of the merged slice against the technical proposal of its work (#839)', async () => {
    const proposal = { files: ['src/total.ts'] };
    Object.assign(model, { technical: { proposal, estimate: { scope: 'A1', reasons: [] }, app: 'webapp', at: 'ahora' } });

    await finishMergedWorks([229], []);

    expect(noteMergedChange).toHaveBeenCalledWith({
      pr: 229,
      source: 'issue',
      issueNumber: 228,
      proposal: { technical: proposal, estimated: 'A1' },
      app: 'webapp',
    });
    expect(settleShadowOnMerge).toHaveBeenCalledWith(229);
  });

  it('notes it without an estimate when its work has no proposal', async () => {
    await finishMergedWorks([229], []);

    expect(noteMergedChange).toHaveBeenCalledWith({ pr: 229, source: 'issue', issueNumber: 228 });
  });

  it('finishes one with a block, as one closed outside by that merge (a Linear issue its integration closed)', async () => {
    readPrStatus.mockResolvedValue(pr({ number: 251, state: 'MERGED', headRefName: 'ronin/250/slice-2', baseRefName: 'main' }));
    Object.assign(model, { finishedWork: 'w250' });

    await finishMergedWorks([251], []);

    expect(model.writes).toContain('finishMerged 250');
    expect(outbox.dispatched).toEqual(['w250']);
  });

  it('sends nothing when the work still has a task to merge', async () => {
    Object.assign(model, { finishedWork: null });

    await finishMergedWorks([229], []);

    expect(model.writes).toContain('finishMerged 228');
    expect(outbox.dispatched).toEqual([]);
  });

  it('leaves a PR that was closed without merging to the planner', async () => {
    readPrStatus.mockResolvedValue(pr({ number: 229, state: 'CLOSED', headRefName: 'ronin/228/slice-1' }));

    await finishMergedWorks([229], []);

    expect(model.writes).toEqual([]);
    expect(outbox.dispatched).toEqual([]);
  });
});

describe('agentTaskFor', () => {
  it("routes to implement-slice for a spec's tracking issue", () => {
    expect(agentTaskFor(issue({ direct: false }), 2, 'Tabla de citas')).toEqual(
      expect.objectContaining({
        type: 'implement-slice',
        issueNumber: 228,
        sliceIndex: 2,
        sliceTitle: 'Tabla de citas',
      }),
    );
  });

  it('routes to fix-issue for a direct issue', () => {
    expect(agentTaskFor(issue({ direct: true }), 0, 'Fix — Login redirects to 404')).toEqual(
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

describe('discoverDelegatedIssues', () => {
  it('seeds and starts an issue delegated to ronin, without labeling it (#970)', async () => {
    ingest.delegated = [{ number: 500, title: 'Login redirects to 404' }];

    const started = await discoverDelegatedIssues();

    expect(model.writes).toEqual(['seedTask 500 Fix — Login redirects to 404', 'state 500 in-progress']);
    // Returned so tickOneRepo can start this issue's first slice the same
    // tick — see the function's doc comment.
    expect(started).toEqual([{ number: 500, title: 'Login redirects to 404', url: expect.stringContaining('/issues/500'), direct: true, attempts: 0 }]);
  });

  it('does nothing when nothing was delegated', async () => {
    const started = await discoverDelegatedIssues();

    expect(started).toEqual([]);
    expect(model.writes).toEqual([]);
  });

  // Regression: this function runs directly in tick(), outside runIssueStep's
  // safety net, so a failure processing one issue must not escape and
  // abort the whole tick — it must escalate that one issue and move on.
  it('escalates instead of throwing when starting a delegated issue fails', async () => {
    ingest.delegated = [{ number: 501, title: 'Crashes on load' }];
    Object.assign(model, { failOnce: new Error('el modelo no respondió') });

    await expect(discoverDelegatedIssues()).resolves.toEqual([]);

    expect(notifyBlocker).toHaveBeenCalled();
    expect(model.writes).toEqual(['state 501 blocked']);
  });

  // A JIRA issue's id is a number (`249363`); treating it as GitHub's labeled
  // `/issues/249363` and 404'd, then blocked the work.
  it('starts a delegated issue of another tracker', async () => {
    const ref = { connectionId: 'c1', kind: 'work' as const, id: '249363' };
    ingest.delegated = [{ number: null, title: 'El total', ref, key: 'APP-12', url: 'https://contoso.atlassian.net/browse/APP-12' }];

    const started = await discoverDelegatedIssues();

    expect(model.writes).toEqual(['seedTask [object Object] Fix — El total', 'state [object Object] in-progress']);
    expect(started).toEqual([
      {
        number: null,
        title: 'El total',
        url: 'https://contoso.atlassian.net/browse/APP-12',
        work: { ref, key: 'APP-12' },
        direct: true,
        attempts: 0,
      },
    ]);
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

  it('cleans up the spike checkout on success', async () => {
    runAgentTask.mockResolvedValue(undefined);

    await processSpikeCandidate(candidate);

    expect(removeBranchCheckout).toHaveBeenCalledWith('ronin/571/spike');
  });

  it('does not react to the trigger when the agent task throws, so the next tick retries it', async () => {
    runAgentTask.mockRejectedValue(new Error('boom'));

    await processSpikeCandidate(candidate);

    expect(addReaction).not.toHaveBeenCalled();
  });

  it('still cleans up the checkout when the agent task throws', async () => {
    runAgentTask.mockRejectedValue(new Error('boom'));

    await processSpikeCandidate(candidate);

    expect(removeBranchCheckout).toHaveBeenCalledWith('ronin/571/spike');
  });

  it('swallows the error instead of propagating it', async () => {
    runAgentTask.mockRejectedValue(new Error('boom'));

    await expect(processSpikeCandidate(candidate)).resolves.not.toThrow();
  });
});

// #503: in personal mode, what the dev asked from the dashboard on a PR this
// ronin didn't open runs, and only that.
describe('askedExternalJobs', () => {
  it("takes only the dashboard's adjustments, on the PRs that have one waiting", async () => {
    ingest.db = {};
    waiting.numbers = [499, 500];
    const asked = { id: 14, kind: 'command', body: 'Que valide el campo', reactionsEyes: 0, authorLogin: 'dev' };
    findPrsNeedingReview.mockReset().mockResolvedValue({
      reviewCandidates: [{ prNumber: 501 }],
      trustedFixCandidates: [{ prNumber: 499, headRefName: 'ronin/489/slice-1', trigger: [asked], openThreads: [] }],
    });

    const jobs = await askedExternalJobs();
    const none = ((waiting.numbers = []), await askedExternalJobs());

    expect(findPrsNeedingReview).toHaveBeenCalledWith([499, 500]);
    expect(jobs.map((j) => j.lock)).toEqual(['pr-499']);
    expect(none).toEqual([]);
    ingest.db = null;
  });
});

describe('processTrustedFixCandidate', () => {
  const candidate = {
    prNumber: 599,
    headRefName: 'feat/cambio-cliente',
    trigger: [{ id: 9, kind: 'issue' as const, body: '@ronin /fix-comments', reactionsEyes: 0, authorLogin: 'someone' }],
    openThreads: [{ id: 'T5', body: 'BranchId reasignado incondicionalmente' }],
  };

  it('runs fix-findings from the person, on their PR', async () => {
    runAgentTask.mockResolvedValue(undefined);

    await processTrustedFixCandidate(candidate);

    expect(runAgentTask).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'fix-findings',
        from: 'person',
        pr: 'other',
        prNumber: 599,
        headRefName: 'feat/cambio-cliente',
        asked: candidate.trigger,
        openThreads: candidate.openThreads,
      }),
    );
  });

  it('does not react when the agent task throws, so the next tick retries it', async () => {
    runAgentTask.mockRejectedValue(new Error('boom'));

    await processTrustedFixCandidate(candidate);

    expect(addReaction).not.toHaveBeenCalled();
  });

  it("leaves alone a request from the tablero it couldn't take: another process has it", async () => {
    const asked = { id: 31, kind: 'command' as const, body: 'Agregá un test', reactionsEyes: 0, authorLogin: 'ana-dev' };
    waiting.claims = false;

    await processTrustedFixCandidate({ ...candidate, trigger: [asked] });

    expect(runAgentTask).not.toHaveBeenCalled();
    waiting.claims = true;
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
// unrelated openRoninPrs failure — untestable on its own, and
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
    findPrsNeedingReview.mockReset();
  });

  // #501: until the workspace has issues, code and an agent, nothing of its repos runs.
  it('runs nothing of a repo whose workspace still needs its integrations', async () => {
    findPrsNeedingReview.mockResolvedValue({ reviewCandidates: [candidate(41)], trustedFixCandidates: [] });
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
    findPrsNeedingReview.mockResolvedValue({ reviewCandidates: [candidate(41), candidate(42)], trustedFixCandidates: [] });

    await runScoped({ flows: ['review'], resources: ['pr-41'] });

    expect(findPrsNeedingReview).toHaveBeenCalledWith([41]);
    expect(runExternalReview).toHaveBeenCalledTimes(1);
    expect(runExternalReview).toHaveBeenCalledWith(expect.objectContaining({ prNumber: 41 }));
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
    });

    await runExternalReviews();

    expect(runExternalReview).toHaveBeenCalledTimes(2);
    expect(runExternalReview).toHaveBeenCalledWith(expect.objectContaining({ prNumber: 305, headSha: 'abc123' }));
    expect(runExternalReview).toHaveBeenCalledWith(expect.objectContaining({ prNumber: 306, headSha: 'def456' }));
    // Commit status keyed to the candidate's known head SHA, no extra `gh pr view`.
    expect(setReviewStatus).toHaveBeenCalledWith(305, 'pending', expect.any(String), { sha: 'abc123' });
    expect(setReviewStatus).toHaveBeenCalledWith(305, 'success', expect.any(String), { sha: 'abc123' });
  });

  it('runs one fix-findings task per trusted-fix candidate', async () => {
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
    });

    await runExternalReviews();

    expect(runAgentTask).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'fix-findings', pr: 'other', prNumber: 599, headRefName: 'feat/cambio-cliente' }),
    );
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
    expect(runAgentTask).toHaveBeenCalledWith(expect.objectContaining({ type: 'fix-findings', pr: 'other', prNumber: 599 }));
  });

  it('does not throw, and runs nothing, when discovery itself fails', async () => {
    findPrsNeedingReview.mockRejectedValue(new Error('gh exploded'));

    await expect(runExternalReviews()).resolves.toBeUndefined();

    expect(runAgentTask).not.toHaveBeenCalled();
  });

  it('does nothing when there are no candidates of either kind', async () => {
    findPrsNeedingReview.mockResolvedValue({ reviewCandidates: [], trustedFixCandidates: [] });

    await runExternalReviews();

    expect(runAgentTask).not.toHaveBeenCalled();
  });
});

describe('runIssueStep', () => {
  // Its attempts, from the work (trackingIssueOf).
  const issue = { number: 350, title: 't', url: 'u', direct: true, attempts: 3 };

  it('resets the error counter in the model when the step goes through, and lets the work go if it is no longer worked', async () => {
    await runIssueStep(issue, async () => {});

    expect(model.writes).toEqual(['resetAttempts 350', 'release 350 runner-1']);
  });

  it('leaves an issue without a counter alone', async () => {
    await runIssueStep({ ...issue, attempts: 0 }, async () => {});

    expect(model.writes).toEqual(['release 350 runner-1']);
  });

  it('does not count a transient GitHub error, nor block on it', async () => {
    await runIssueStep(issue, async () => {
      throw new IntegrationError('transient', 'GitHub respondió 500');
    });

    expect(model.writes).toEqual(['release 350 runner-1']);
  });

  it('counts any other error in the model, and blocks once over the limit', async () => {
    const fail = async () => {
      throw new Error('claude exited with code 1');
    };

    await runIssueStep(issue, fail);
    model.attempts = 99;
    await runIssueStep(issue, fail);

    expect(model.writes.filter((w) => !w.startsWith('release'))).toEqual(['countAttempt 350', 'countAttempt 350', 'state 350 blocked']);
    expect(notifyBlocker).toHaveBeenCalledTimes(1);
  });
});

describe('primarySpecPath — which file is the spec', () => {
  it("takes a spec folder's spec.md, whatever the order, and otherwise the file under specs/", () => {
    // Act
    const folder = primarySpecPath(['docs/ronin/specs/2026-11-24-descuentos/design.md', 'docs/ronin/specs/2026-11-24-descuentos/spec.md']);
    const single = primarySpecPath(['docs/ronin/notas.md', 'docs/ronin/specs/2026-10-23-direcciones-design.md']);

    // Assert
    expect(folder).toBe('docs/ronin/specs/2026-11-24-descuentos/spec.md');
    expect(single).toBe('docs/ronin/specs/2026-10-23-direcciones-design.md');
  });
});

describe('adoptSpecOrigin — the issue a /spec came from', () => {
  it("keeps the person's description and adds the spec's links at the end, without a label (#970)", async () => {
    issueBody.mockResolvedValueOnce('Quiero guardar varias direcciones.\n');
    const issue = await adoptSpecOrigin(300, ['docs/ronin/specs/2026-10-23-direcciones-design.md']);
    expect(issue).toEqual({ number: 300, url: 'https://github.com/contoso/contoso/issues/300' });
    expect(setIssueBody).toHaveBeenCalledWith(
      300,
      'Quiero guardar varias direcciones.\n\n## Spec\n\n- [docs/ronin/specs/2026-10-23-direcciones-design.md](https://github.com/contoso/contoso/blob/main/docs/ronin/specs/2026-10-23-direcciones-design.md)\n',
    );
  });
});

// #508: without quota nothing starts and nothing counts; a run the limit
// cuts waits the same way.
describe('without Claude quota', () => {
  const out = () => new AgentQuotaError('sin cuota', { resetAt: '2099-01-01T05:00:00.000Z', gated: true });
  const cut = () => new AgentQuotaError('limit', { resetAt: '2099-01-01T05:00:00.000Z' });

  it('an issue step counts no attempt and does not block: the work waits, blocked only in the model', async () => {
    const error = cut();

    await runIssueStep(issue(), async () => {
      throw error;
    });

    expect(model.writes.filter((w) => w.startsWith('countAttempt'))).toEqual([]);
    expect(notifyBlocker).not.toHaveBeenCalled();
    expect(quotaWaits).toEqual([[228, error]]);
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
    // Arrange
    specFlags.clear();
    specFlags.set(40, 'ready');
    readSpecPrs.mockResolvedValueOnce([{ number: 40, state: 'OPEN', isDraft: false, headRefName: 'spec/x' }]);
    gate.wait = out();

    // Act
    const started = await discoverAssignedSpecs();

    // Assert
    expect(started).toEqual([]);
    expect(readSpecPrs).toHaveBeenLastCalledWith([40]);
    expect(specFlags.get(40)).toBe('ready');
  });

  it('takes a spec merged by hand even while the quota is out, without merging it again', async () => {
    // Arrange
    specFlags.clear();
    readSpecPrs.mockResolvedValueOnce([
      { number: 41, state: 'MERGED', isDraft: false, headRefName: 'ronin/9/spec' },
      { number: 42, state: 'OPEN', isDraft: true, headRefName: 'ronin/8/spec' },
    ]);
    specPathsOfPr.mockRejectedValueOnce(new Error('cut here'));
    gate.wait = out();
    setSpecPrState.mockClear();

    // Act
    await discoverAssignedSpecs([41, 42]);

    // Assert
    expect(setSpecPrState).toHaveBeenNthCalledWith(1, ingest.db, 'contoso/contoso', 41, 'in-progress');
    expect(specPathsOfPr).toHaveBeenCalledWith(41);
    expect(mergeSpecPr).not.toHaveBeenCalled();
  });

  // #970: which spec PRs were handed to ronin, and whether one already started, is the model's.
  it("reads nothing on GitHub while no spec is handed to ronin, and never one that's taken", async () => {
    // Arrange
    specFlags.clear();
    specFlags.set(43, 'done');
    readSpecPrs.mockClear();

    // Act
    await discoverAssignedSpecs([43]);

    // Assert
    expect(readSpecPrs).not.toHaveBeenCalled();
  });

  it('drops the fix tried before the spec and unblocks its work before anything starts, and then plans', async () => {
    // Arrange
    specFlags.clear();
    model.writes.length = 0;
    gate.wait = null;
    let before: string[] = [];
    runAgentTask.mockImplementationOnce(async () => {
      before = model.writes.map((w) => w.split(' ')[0]!);
      return 'ok';
    });
    const ref = { connectionId: 'conn-linear', kind: 'work', id: 'uuid-12' };
    (model as { workOfChange?: unknown }).workOfChange = { workId: '7', ref, key: 'ENG-12', url: 'https://linear.app/x/issue/ENG-12' };
    readSpecPrs.mockResolvedValueOnce([{ number: 45, state: 'MERGED', isDraft: false, headRefName: 'ronin/eng-12/spec' }]);
    specPathsOfPr.mockResolvedValueOnce(['docs/ronin/specs/a.md']);

    // Act
    await discoverAssignedSpecs([45]);
    delete (model as { workOfChange?: unknown }).workOfChange;

    // Assert
    expect(before).toEqual(['addSpecLinks', 'awaitPlan', 'state', 'claim', 'unblock']);
    expect(runAgentTask).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'plan', specPaths: ['docs/ronin/specs/a.md'] }));
    expect(specFlags.get(45)).toBe('done');
  });

  it('forgets a spec PR handed to ronin that was closed without merging', async () => {
    // Arrange
    specFlags.clear();
    specFlags.set(44, 'ready');
    readSpecPrs.mockResolvedValueOnce([{ number: 44, state: 'CLOSED', isDraft: false, headRefName: 'ronin/7/spec' }]);

    // Act
    await discoverAssignedSpecs();

    // Assert
    expect(specFlags.has(44)).toBe(false);
  });
});

// #501, B7c: the issue a merged spec's work goes on.
describe('trackSpec', () => {
  beforeEach(() => {
    model.writes.length = 0;
    activeRepo.mockReturnValue({ productRepo: 'acme/product', worktreeBaseRef: 'origin/main' });
  });
  afterEach(() => {
    delete (model as { workOfChange?: unknown }).workOfChange;
  });

  it("takes a Linear work's spec to its work, with the spec's links on its issue there", async () => {
    const ref = { connectionId: 'conn-linear', kind: 'work', id: 'uuid-12' };
    (model as { workOfChange?: unknown }).workOfChange = { workId: '7', ref, key: 'ENG-12', url: 'https://linear.app/x/issue/ENG-12' };

    const tracked = await trackSpec({ number: 41, headRefName: 'ronin/eng-12/spec' }, ['docs/ronin/specs/a.md'], 'El total');

    expect(tracked).toEqual({ task: { number: null, target: ref, branch: 'eng-12', key: 'ENG-12', workId: '7' }, url: 'https://linear.app/x/issue/ENG-12' });
    expect(model.writes).toEqual([
      expect.stringMatching(
        /^addSpecLinks \[object Object\] - \[docs\/ronin\/specs\/a\.md\]\(https:\/\/github\.com\/acme\/product\/blob\/main\/docs\/ronin\/specs\/a\.md\)/,
      ),
    ]);
  });

  it("puts a /spec's GitHub issue in the model as the spec's work (#838)", async () => {
    trackers.adoptRepoIssue.mockClear();

    const tracked = await trackSpec({ number: 41, headRefName: 'ronin/12/spec' }, ['docs/ronin/specs/a.md'], 'El total');

    expect(tracked.task.number).toBe(12);
    expect(trackers.adoptRepoIssue).toHaveBeenCalledWith(ingest.db, 'acme/product', 12, { origin: 'spec', by: null });
  });

  it("makes a spec a person wrote a work of the workspace's tracker, in the model (#838)", async () => {
    const ref = { connectionId: 'c1', kind: 'work', id: 'acme/product#88' };
    trackers.createTrackerWork.mockResolvedValueOnce({ id: '9', work: { ref, key: '#88', url: 'https://github.com/acme/product/issues/88' }, created: true });

    const tracked = await trackSpec({ number: 41, headRefName: 'docs/total' }, ['docs/ronin/specs/a.md'], 'El total');

    expect(tracked).toEqual({ task: expect.objectContaining({ number: 88 }), url: 'https://github.com/acme/product/issues/88' });
    expect(trackers.createTrackerWork).toHaveBeenCalledWith({}, 'acme/product', { title: '[spec] El total', body: expect.any(String) }, 'spec:pr-41', {
      origin: 'spec',
      by: null,
    });
  });

  it('with Linear, the spec a person wrote is a Linear work', async () => {
    const ref = { connectionId: 'c2', kind: 'work', id: 'uuid-13' };
    trackers.repoTracker.mockResolvedValueOnce({ db: {}, connectionId: 'c2', integration: 'linear', issues: {} });
    trackers.createTrackerWork.mockResolvedValueOnce({ id: '10', work: { ref, key: 'ENG-13', url: 'https://linear.app/x/issue/ENG-13' }, created: true });

    const tracked = await trackSpec({ number: 42, headRefName: 'docs/total' }, ['docs/ronin/specs/a.md'], 'El total');

    expect(tracked).toEqual({ task: { number: null, target: ref, branch: 'eng-13', key: 'ENG-13', workId: '10' }, url: 'https://linear.app/x/issue/ENG-13' });
    expect(trackers.createTrackerWork).toHaveBeenLastCalledWith(
      {},
      'acme/product',
      expect.objectContaining({ title: '[spec] El total' }),
      'spec:pr-42',
      expect.anything(),
    );
  });
});

describe('specPathsOf', () => {
  it('reads the spec files its issue links to, on any base branch', () => {
    const body =
      '- [docs/specs/a.md](https://github.com/contoso/contoso/blob/develop/docs/specs/a.md)\n- [b](https://github.com/otra/cosa/blob/main/b.md)\n- [plans/a.md](https://github.com/contoso/contoso/blob/develop/plans/a.md)';

    expect(specPathsOf(body)).toEqual(['docs/specs/a.md', 'plans/a.md']);
    expect(specPathsOf('Sin spec.')).toEqual([]);
  });

  it('reads them too when the tracker wraps each address in <>, as Linear does', () => {
    const body =
      '## Spec\n\n* [docs/specs/a/spec.md](<https://github.com/contoso/contoso/blob/develop/docs/specs/a/spec.md>)\n* [docs/specs/a/design.md](<https://github.com/contoso/contoso/blob/develop/docs/specs/a/design.md>)';

    const paths = specPathsOf(body);

    expect(paths).toEqual(['docs/specs/a/spec.md', 'docs/specs/a/design.md']);
  });

  it('reads them too when GitHub web is at another address', async () => {
    const { config } = (await import('@platform/config/config.js')) as unknown as { config: { githubWebUrl: string } };
    config.githubWebUrl = 'http://127.0.0.1:3961';
    const body =
      '- [docs/specs/a.md](http://127.0.0.1:3961/contoso/contoso/blob/develop/docs/specs/a.md)\n- [b](http://127.0.0.1:3961/otra/cosa/blob/main/b.md)';

    try {
      expect(specPathsOf(body)).toEqual(['docs/specs/a.md']);
    } finally {
      config.githubWebUrl = 'https://github.com';
    }
  });
});

describe('specPathsOfIssue', () => {
  afterEach(() => {
    delete (model as { conversation?: unknown }).conversation;
  });

  it("reads a work of another tracker's spec from its body in the model, so its plan can run again", async () => {
    (model as { conversation?: unknown }).conversation = {
      work: { body: 'El pedido.\n\n## Spec\n\n* [docs/specs/a/spec.md](<https://github.com/contoso/contoso/blob/develop/docs/specs/a/spec.md>)' },
      messages: [],
    };

    const paths = await specPathsOfIssue(
      issue({ number: null, work: { ref: { connectionId: 'c1', kind: 'work', id: 'ENG-12' }, key: 'ENG-12' } } as Partial<TrackingIssue>),
    );

    expect(paths).toEqual(['docs/specs/a/spec.md']);
  });

  it('a direct issue has no spec', async () => {
    const paths = await specPathsOfIssue(issue({ direct: true }));

    expect(paths).toEqual([]);
  });
});

// #508: what a person waits on goes first, in the pool and for the slots.
// #501, plan B, B2b: the issues in progress come from the model, read by the issues contract.
describe('the issues in progress, from the model', () => {
  beforeEach(() => {
    ingest.db = { updateTable: () => ({ set: () => ({ where: () => ({ execute: async () => [] }) }) }) };
    activeRepo.mockReturnValue({ productRepo: 'acme/product' });
    slotTurns.length = 0;
    findPrsNeedingReview.mockResolvedValue({ reviewCandidates: [], trustedFixCandidates: [] });
    openRoninPrs.mockResolvedValue([]);
  });
  afterEach(() => {
    ingest.db = null;
    ingest.working = [];
    ingest.closedInTracker = [];
  });

  it("takes the model's works, and leaves out one closed in the tracker", async () => {
    ingest.working = [workOf(228), workOf(229)];
    ingest.closedInTracker = [229];

    ingest.tracked = [];
    await runScoped({ flows: ['issues'], resources: ['issue-228', 'issue-229'] });

    expect(slotTurns.map(([kind]) => kind)).toEqual(['issue']);
    // Its closed_outside block, although the read of what changed missed the close.
    expect(ingest.tracked).toEqual(['x/y#229']);
  });

  it("says what the tick used to read in an issue's labels from its work (#970)", () => {
    const direct = trackingIssueOf(workOf(228, { attempts: 2 }));
    const spec = trackingIssueOf(workOf(230, { origin: 'spec', options: { stackPrs: true }, url: null }));

    expect(direct).toMatchObject({ direct: true, attempts: 2 });
    expect(spec).toMatchObject({ url: expect.stringContaining('/issues/230'), direct: false, attempts: 0 });
    expect(spec).not.toHaveProperty('labels');
  });

  it('takes a planned request as a spec, not as a direct issue', () => {
    const planned = trackingIssueOf(workOf(231, { origin: 'request', options: { planned: true } }));

    expect(planned.direct).toBe(false);
    expect(agentTaskFor(planned, 0, 'API').type).toBe('implement-slice');
  });
});

describe('the order of the pool', () => {
  afterEach(() => {
    ingest.db = null;
    ingest.working = [];
  });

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
    // The planner works issues only with a database (#501, B2a), and takes them from the model (B2b).
    ingest.db = { updateTable: () => ({ set: () => ({ where: () => ({ execute: async () => [] }) }) }) };
    ingest.working = [workOf(228)];
    activeRepo.mockReturnValue({ productRepo: 'acme/product' });
    slotTurns.length = 0;
    runExternalReview.mockResolvedValue(undefined);
    findPrsNeedingReview.mockResolvedValue({ reviewCandidates: [review], trustedFixCandidates: [] });
  });

  it("puts someone else's PR review ahead of an issue's new work", async () => {
    openRoninPrs.mockResolvedValue([]);

    await runScoped({ flows: ['issues', 'review'], resources: ['issue-228', 'pr-41'] });

    expect(slotTurns).toEqual([
      ['external-review', 30],
      ['issue', 20],
    ]);
  });

  it('puts an issue whose PR has changes requested first', async () => {
    openRoninPrs.mockResolvedValue([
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
    snapshot: { origin: 'assigned', stackPrs: false, plan: null, tasks: [], changes, rootBranch: 'main', quota: true, paused: false },
    actions,
  });

  it('records the stack before deciding, then starts the slice the planner names', async () => {
    planWork.mockResolvedValue(planned([{ kind: 'start_task', position: 2 }]));
    getSlices.mockResolvedValue([
      { index: 0, title: 'Slice 1', checked: true, prNumber: 229 },
      { index: 1, title: 'Fix — el total', checked: false, prNumber: null },
    ]);
    runAgentTask.mockResolvedValue('Abrí el PR');

    await planIssue(issue({ direct: true }), [pr({ number: 230, sliceIndex: 0, headRefName: 'ronin/228/slice-1', baseRefName: 'main' })]);

    expect(model.writes[0]).toBe('slicePr 228 0 [object Object]');
    expect(planWork).toHaveBeenCalledWith({ opts: { requests: true } }, 228);
    expect(runAgentTask).toHaveBeenCalledWith(expect.objectContaining({ type: 'fix-issue', sliceIndex: 1, sliceTitle: 'Fix — el total' }));
  });

  it('drops the tasks from before when it runs the plan again', async () => {
    // Arrange
    planWork.mockResolvedValue(planned([{ kind: 'plan' }]));
    issueBody.mockResolvedValueOnce('## Spec\n\n- [a](https://github.com/contoso/contoso/blob/main/docs/ronin/specs/a.md)');
    activeRepo.mockReturnValue({ productRepo: 'contoso/contoso', worktreeBaseRef: 'origin/main' });
    runAgentTask.mockResolvedValue('ok');

    // Act
    await planIssue(issue(), []);

    // Assert
    expect(model.writes).toContain('awaitPlan 228');
    expect(runAgentTask).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'plan', specPaths: ['docs/ronin/specs/a.md'] }));
  });

  it('follows the autonomy of each open PR of a work with a technical proposal (#839)', async () => {
    const technical = { proposal: { files: ['src/total.ts'] }, estimate: { scope: 'A1', reasons: [] }, app: 'webapp', at: 'ahora' };
    Object.assign(model, { technical });
    planWork.mockResolvedValue(planned([]));
    changeAutonomyStep.mockClear();

    await planIssue(issue(), [pr({ number: 230, sliceIndex: 0, headRefName: 'ronin/228/slice-1', baseRefName: 'main' })]);

    expect(changeAutonomyStep).toHaveBeenCalledWith({ technical, issueNumber: 228, pr: expect.objectContaining({ number: 230 }) });
  });

  it('leaves the autonomy alone while the work is paused (#973)', async () => {
    // Arrange
    const technical = { proposal: { files: ['src/total.ts'] }, estimate: { scope: 'A1', reasons: [] }, app: 'webapp', at: 'ahora' };
    Object.assign(model, { technical, paused: { by: 'persona', at: 'ahora' } });
    planWork.mockResolvedValue(planned([{ kind: 'wait', reason: 'paused' }]));
    changeAutonomyStep.mockClear();

    // Act
    await planIssue(issue(), [pr({ number: 230, sliceIndex: 0, headRefName: 'ronin/228/slice-1', baseRefName: 'main' })]);

    // Assert
    expect(changeAutonomyStep).not.toHaveBeenCalled();
    expect(runAgentTask).not.toHaveBeenCalled();
  });

  it('leaves the autonomy alone when the work has no technical proposal', async () => {
    planWork.mockResolvedValue(planned([]));
    changeAutonomyStep.mockClear();

    await planIssue(issue(), [pr({ number: 230, sliceIndex: 0, headRefName: 'ronin/228/slice-1', baseRefName: 'main' })]);

    expect(changeAutonomyStep).not.toHaveBeenCalled();
  });

  it('answers what the planner says, then decides again without the requests and does what it says', async () => {
    planWork.mockResolvedValueOnce(planned([{ kind: 'answer', change: KEY }])).mockResolvedValueOnce(planned([{ kind: 'internal_review', change: KEY }]));
    const asked = { id: 9, kind: 'command', body: 'Que redondee', reactionsEyes: 0, authorLogin: 'ana' };
    tableroMentions.mockResolvedValue([asked]);
    runAgentTask.mockResolvedValue('Listo');

    await planIssue(issue(), [pr({ number: 230, sliceIndex: 0, headRefName: 'ronin/228/slice-1', baseRefName: 'main' })]);

    expect(runAgentTask).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'fix-findings', from: 'person', pr: 'own', prNumber: 230, asked: [asked], openThreads: [] }),
    );
    expect(planWork).toHaveBeenLastCalledWith({ opts: { requests: false } }, 228);
    expect(planWork).toHaveBeenCalledTimes(2);
    expect(runInternalReview).toHaveBeenCalled();
  });

  it('sends fix-comments to fix-findings with the open threads, in the same run as the other requests (#836)', async () => {
    planWork.mockResolvedValueOnce(planned([{ kind: 'answer', change: KEY }])).mockResolvedValueOnce(planned([]));
    const asked = { id: 9, kind: 'command', body: '/fix-comments\n\ny un test', reactionsEyes: 0, authorLogin: 'ana' };
    const question = { id: 10, kind: 'command', body: '¿Por qué redondea así?', reactionsEyes: 0, authorLogin: 'ana' };
    tableroMentions.mockResolvedValue([asked, question]);
    runAgentTask.mockResolvedValue('Listo');

    await planIssue(issue(), [pr({ number: 230, sliceIndex: 0, headRefName: 'ronin/228/slice-1', baseRefName: 'main' })]);

    expect(runAgentTask).toHaveBeenCalledTimes(1);
    expect(runAgentTask).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'fix-findings', from: 'person', pr: 'own', prNumber: 230, asked: [asked, question] }),
    );
    expect(othersOpenThreads).toHaveBeenCalledWith(230);
  });

  it('sends a request in words with the open threads too, to answer the ones it touches (#995)', async () => {
    planWork.mockResolvedValueOnce(planned([{ kind: 'answer', change: KEY }])).mockResolvedValueOnce(planned([]));
    const asked = { id: 11, kind: 'command', body: 'Renombra total a subtotal y contesta el hilo', reactionsEyes: 0, authorLogin: 'ana' };
    const thread = { id: 'thread:PRRT_1', commentId: 501, body: 'total no es el nombre correcto' };
    tableroMentions.mockResolvedValue([asked]);
    othersOpenThreads.mockResolvedValue([thread]);
    runAgentTask.mockResolvedValue('Listo');

    await planIssue(issue(), [pr({ number: 230, sliceIndex: 0, headRefName: 'ronin/228/slice-1', baseRefName: 'main' })]);

    expect(othersOpenThreads).toHaveBeenCalledWith(230);
    expect(runAgentTask).toHaveBeenCalledWith(expect.objectContaining({ type: 'fix-findings', asked: [asked], openThreads: [thread] }));
  });

  it('sends the general comments and the reviews’ text too, without what was asked (#1080)', async () => {
    planWork.mockResolvedValueOnce(planned([{ kind: 'answer', change: KEY }])).mockResolvedValueOnce(planned([]));
    const asked = { id: 12, kind: 'command', body: '/fix-comments', reactionsEyes: 0, authorLogin: 'ana' };
    const general = { kind: 'issue', id: '31', author: 'luis-qa', body: 'Falta el changelog.' };
    tableroMentions.mockResolvedValue([asked]);
    ownPrGeneralComments.mockResolvedValueOnce([general]);
    runAgentTask.mockResolvedValue('Listo');

    await planIssue(issue(), [pr({ number: 230, sliceIndex: 0, headRefName: 'ronin/228/slice-1', baseRefName: 'main' })]);

    expect(ownPrGeneralComments).toHaveBeenCalledWith(230, [12]);
    expect(runAgentTask).toHaveBeenCalledWith(expect.objectContaining({ type: 'fix-findings', generalComments: [general] }));
  });

  it('sweeps the auto-merge after the internal review, but not in personal mode, where the dev merges (#592)', async () => {
    const { config } = (await import('@platform/config/config.js')) as unknown as { config: { mode?: string } };
    planWork.mockResolvedValue(planned([{ kind: 'internal_review', change: KEY }]));
    const prs = [pr({ number: 230, sliceIndex: 0, headRefName: 'ronin/228/slice-1', baseRefName: 'main' })];

    await planIssue(issue(), prs);
    const team = sweepAutoMerge.mock.calls.length;
    config.mode = 'personal';
    try {
      await planIssue(issue(), prs);
    } finally {
      delete config.mode;
    }

    expect(team).toBe(1);
    expect(sweepAutoMerge).toHaveBeenCalledTimes(1);
    expect(runInternalReview).toHaveBeenCalledTimes(2);
  });

  it('asks for the presentation of the PR after its internal review, only while it stays open', async () => {
    // Arrange
    planWork.mockResolvedValue(planned([{ kind: 'internal_review', change: KEY }]));
    const prs = [pr({ number: 230, sliceIndex: 0, headRefName: 'ronin/228/slice-1', baseRefName: 'main' })];
    presentOwnPr.mockClear();
    readPrStatus.mockResolvedValueOnce(pr({ number: 230, state: 'OPEN', headRefOid: 'abc1234' }));
    readPrStatus.mockResolvedValueOnce(pr({ number: 230, state: 'MERGED', headRefOid: 'abc1234' }));

    // Act
    await planIssue(issue(), prs);
    await planIssue(issue(), prs);

    // Assert
    expect(presentOwnPr).toHaveBeenCalledTimes(1);
    expect(presentOwnPr).toHaveBeenCalledWith(230, 'abc1234');
  });

  it('blocks a fix-issue that asks for more, the notice first so the block has its reason', async () => {
    planWork.mockResolvedValue(planned([{ kind: 'start_task', position: 1 }]));
    getSlices.mockResolvedValue([{ index: 0, title: 'Fix — el total', checked: false, prNumber: null }]);
    runAgentTask.mockResolvedValue('Pregunté en el issue.\nRONIN_STATUS: needs-info');

    await planIssue(issue({ direct: true }), []);

    expect(notifyBlocker).toHaveBeenCalledWith(expect.objectContaining({ reason: 'ronin necesita información para seguir con este issue' }));
    expect(model.writes).toContain('state 228 blocked');
  });

  it('keeps what a slice reported in its block, never as a comment: its questions, and which slice of several (#1189)', async () => {
    // Arrange
    planWork.mockResolvedValue(planned([{ kind: 'start_task', position: 2 }]));
    const slices = [
      { index: 0, title: 'Leer pedidos', checked: true, prNumber: 230 },
      { index: 1, title: 'Exportar a CSV', checked: false, prNumber: null },
    ];
    getSlices.mockResolvedValue(slices);
    const questions = [{ text: '¿Dónde se guarda el CSV?', options: ['En el bucket', 'Se descarga'] }];
    runAgentTask.mockImplementation(async (task: { onReport?: (r: unknown) => unknown }) => {
      await task.onReport?.({ threads: [], summary: 'Falta el permiso del bucket.', status: 'needs-info', waitingFor: 'answer', questions });
      return 'Me detuve.\nRONIN_STATUS: needs-info';
    });

    // Act
    await planIssue(issue(), []);

    // Assert
    expect(notifyBlocker).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: 'ronin necesita información para seguir con este issue',
        excerpt: 'Falta el permiso del bucket.',
        waitingFor: 'answer',
        questions,
        slice: { index: 1, title: 'Exportar a CSV' },
      }),
    );
    expect(model.writes).toContain('state 228 blocked');
  });

  it('says what a person has to do when a slice opened its PR but left a task, with that PR (#1189)', async () => {
    // Arrange
    planWork.mockResolvedValue(planned([{ kind: 'start_task', position: 1 }]));
    getSlices.mockResolvedValue([{ index: 0, title: 'El CI', checked: false, prNumber: 231 }]);
    runAgentTask.mockImplementation(async (task: { onReport?: (r: unknown) => unknown }) => {
      await task.onReport?.({ threads: [], summary: 'Agregar el job a ci.yml.', status: 'needs-info', waitingFor: 'task' });
      return 'Abrí el PR.\nRONIN_STATUS: needs-info';
    });

    // Act
    await planIssue(issue({ direct: true }), []);

    // Assert
    const [notice] = notifyBlocker.mock.calls.at(-1) as [Record<string, unknown>];
    expect(notice).toMatchObject({ reason: 'Falta que alguien haga algo para seguir con este issue', waitingFor: 'task', excerpt: 'Agregar el job a ci.yml.' });
    expect(notice.prUrl).toContain('/pull/231');
    expect(notice).not.toHaveProperty('slice');
  });

  it('blocks a slice of a plan that stops to ask, so the tick does not start it again (#972)', async () => {
    planWork.mockResolvedValue(planned([{ kind: 'start_task', position: 1 }]));
    getSlices.mockResolvedValue([{ index: 0, title: 'El CI de la landing', checked: false, prNumber: null }]);
    runAgentTask.mockResolvedValue('GitHub rechazó el push.\nRONIN_STATUS: needs-info');

    await planIssue(issue(), []);

    expect(runAgentTask).toHaveBeenCalledWith(expect.objectContaining({ type: 'implement-slice', sliceIndex: 0 }));
    expect(notifyBlocker).toHaveBeenCalledWith(expect.objectContaining({ cause: 'needs_info' }));
    expect(model.writes).toContain('state 228 blocked');
  });

  it('leaves a slice that opened its PR in progress', async () => {
    planWork.mockResolvedValue(planned([{ kind: 'start_task', position: 1 }]));
    getSlices.mockResolvedValue([{ index: 0, title: 'El CI de la landing', checked: false, prNumber: null }]);
    runAgentTask.mockResolvedValue('Abrí el PR.\nRONIN_STATUS: done');

    await planIssue(issue(), []);

    expect(notifyBlocker).not.toHaveBeenCalled();
    expect(model.writes).not.toContain('state 228 blocked');
  });

  it("blocks in the tick's words, after counting the attempt that went over", async () => {
    planWork.mockResolvedValue(planned([{ kind: 'block', reason: 'review_not_converging', change: KEY, count: 'attempts' }]));

    await planIssue(issue(), [pr({ number: 230, sliceIndex: 0, headRefName: 'ronin/228/slice-1', baseRefName: 'main' })]);

    expect(notifyBlocker).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'Feedback de review sin converger tras el límite de intentos', excerpt: 'Pull request #230' }),
    );
    expect(model.writes.filter((w) => !w.startsWith('slicePr'))).toEqual(['countChangeAttempt 228 230 1', 'state 228 blocked']);
  });

  it('runs fix-e2e counting the attempt and the failure, and takes both back when the quota cut it', async () => {
    planWork.mockResolvedValue(planned([{ kind: 'fix_checks', change: KEY, signature: 'abc' }]));
    runAgentTask.mockRejectedValue(new AgentQuotaError('sin cuota'));

    const run = planIssue(issue(), [pr({ number: 230, sliceIndex: 0, headRefName: 'ronin/228/slice-1', baseRefName: 'main' })]);

    await expect(run).rejects.toBeInstanceOf(AgentQuotaError);
    expect(runAgentTask).toHaveBeenCalledWith(expect.objectContaining({ type: 'fix-e2e', prNumber: 230 }));
    expect(recordFailureSignature).toHaveBeenCalledWith(230, 'abc');
    expect(model.writes.filter((w) => w.startsWith('countChangeAttempt'))).toEqual(['countChangeAttempt 228 230 1', 'countChangeAttempt 228 230 -1']);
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

  it('finishes the work in the model, whose reflection closes the issue', async () => {
    planWork.mockResolvedValue(planned([{ kind: 'finish' }]));

    await planIssue(issue(), []);

    expect(model.writes).toEqual(['state 228 done']);
  });

  // B6d: one the tick started in the same pass and that was closed outside meanwhile.
  it('leaves alone a work with an open block that stops it, without asking the planner', async () => {
    (model as { stopped?: string }).stopped = 'closed_outside';

    await planIssue(issue(), []);
    delete (model as { stopped?: string }).stopped;

    expect(planWork).not.toHaveBeenCalled();
    expect(runAgentTask).not.toHaveBeenCalled();
  });

  it('does nothing with an issue the model does not have yet', async () => {
    planWork.mockResolvedValue(null);

    await planIssue(issue(), []);

    expect(runAgentTask).not.toHaveBeenCalled();
    expect(model.writes).toEqual([]);
  });
});
