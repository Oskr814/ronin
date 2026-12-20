import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ReviewFinding } from '../types.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { fakeRepo, openPr, PROJECT, type FakePr } from './code-fake.js';

const runAgentTask = vi.fn();
vi.mock('@platform/agents/agent-task.js', () => ({ runAgentTask: (...args: unknown[]) => runAgentTask(...args) }));
let repo: ReturnType<typeof fakeRepo>;
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => repo }));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart' }) }));
const isCommitAvailable = vi.fn();
const fetchCommit = vi.fn();
const pinReviewedSha = vi.fn();
vi.mock('@platform/git/worktree.js', () => ({
  isCommitAvailable: (...args: unknown[]) => isCommitAvailable(...args),
  fetchCommit: (...args: unknown[]) => fetchCommit(...args),
  pinReviewedSha: (...args: unknown[]) => pinReviewedSha(...args),
}));
let reviews: { reviewed: Record<string, string>; failed: Record<string, string>; seeded: boolean };
const setInternalReview = vi.fn();
const seedInternalReviews = vi.fn(async (open: Array<{ number: number; headRefOid: string }>) => {
  for (const pr of open) reviews.reviewed[pr.number] ??= pr.headRefOid;
  reviews.seeded = true;
});
vi.mock('@platform/state/local-state.js', () => ({
  seedInternalReviews: (open: Array<{ number: number; headRefOid: string }>) => seedInternalReviews(open),
  getInternalReviews: async () => reviews,
  setInternalReview: (...args: unknown[]) => setInternalReview(...args),
}));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn(), metric: vi.fn() } }));
const reviewPr = vi.fn();
vi.mock('../publish.js', () => ({ reviewPr: (...args: unknown[]) => reviewPr(...args) }));
vi.mock('../prompts.js', () => ({ reviewTask: (task: unknown) => task }));

const gate = vi.hoisted(() => ({ wait: null as unknown, posted: [] as unknown[][] }));
vi.mock('@platform/quotas/gate.js', async () => {
  const { AgentQuotaError } = await import('@platform/agents/errors.js');
  return {
    quotaWait: async () => gate.wait,
    isQuotaWait: (error: unknown) => error instanceof AgentQuotaError,
    postQuotaWait: async (...args: unknown[]) => {
      gate.posted.push(args);
    },
  };
});

// A change ronin staged (#1220), as the model keeps it.
const staged = vi.hoisted(() => ({ sha: 'b2', marked: [] as unknown[][] }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => ({}) }));
vi.mock('@domains/model/staged.js', () => ({
  stagedById: async () => ({ sha: staged.sha }),
  markStagedReview: async (...args: unknown[]) => void staged.marked.push(args.slice(1)),
}));

const { internalReviewDue, recordStagedReview, reviewStaged, runInternalReview } = await import('../internal.js');
const { AgentQuotaError } = await import('@platform/agents/errors.js');

// ronin's PR, as the tick has it.
let opened: FakePr;
let pr: { number: number; headRefName: string; headRefOid: string; baseRefName: string };

// ronin/review's statuses on the PR, as setStatus got them: [state, description, commit].
const statuses = () => vi.mocked(repo.code.setStatus).mock.calls.map(([, s]) => [s.state, s.description, s.commitSha]);

function finding(overrides: Partial<ReviewFinding> = {}): ReviewFinding {
  return {
    path: 'src/a.ts',
    line: 3,
    type: 'bug',
    severity: 'important',
    category: 'Lógica',
    title: 'Algo falla',
    impact: 'Falla.',
    evidence: [],
    verification: { status: 'reasoned' },
    affectedCode: 'x',
    ...overrides,
  };
}

beforeEach(async () => {
  vi.clearAllMocks();
  repo = fakeRepo();
  opened = await openPr(repo, 'ronin/7/slice-1', { author: repo.code.actor.identity });
  pr = { number: opened.number, headRefName: 'ronin/7/slice-1', headRefOid: opened.head, baseRefName: 'main' };
  vi.spyOn(repo.code, 'setStatus');
  gate.wait = null;
  gate.posted = [];
  staged.sha = 'b2';
  staged.marked = [];
  reviews = { reviewed: {}, failed: {}, seeded: true };
  reviewPr.mockResolvedValue({ findings: [], scope: { mode: 'full' }, agentMs: 1 });
  isCommitAvailable.mockResolvedValue(true);
  pinReviewedSha.mockResolvedValue(undefined);
});

describe('internalReviewDue', () => {
  it('is due until the head is reviewed, and not again on a head it failed on', async () => {
    const n = pr.number;

    expect(await internalReviewDue(pr)).toBe(true);
    reviews = { reviewed: { [n]: pr.headRefOid }, failed: {}, seeded: true };
    expect(await internalReviewDue(pr)).toBe(false);
    reviews = { reviewed: { [n]: 'head0' }, failed: { [n]: pr.headRefOid }, seeded: true };
    expect(await internalReviewDue(pr)).toBe(false);
    reviews = { reviewed: { [n]: 'head0' }, failed: { [n]: 'head0' }, seeded: true };
    expect(await internalReviewDue(pr)).toBe(true);
  });

  it("the first time, counts ronin's PRs already open as reviewed on their head", async () => {
    reviews = { reviewed: {}, failed: {}, seeded: false };
    const other = await openPr(repo, 'ronin/8/slice-1', { author: repo.code.actor.identity });
    const person = await openPr(repo, 'feature/x');

    expect(await internalReviewDue(pr)).toBe(false);
    expect(await internalReviewDue({ number: other.number, headRefOid: 'h41b' })).toBe(true);
    expect(seedInternalReviews).toHaveBeenCalledTimes(1);
    expect(seedInternalReviews).toHaveBeenCalledWith(
      expect.arrayContaining([
        { number: pr.number, headRefOid: pr.headRefOid },
        { number: other.number, headRefOid: other.head },
      ]),
    );
    expect(seedInternalReviews.mock.calls[0][0].map((p) => p.number)).not.toContain(person.number);
  });
});

describe('runInternalReview', () => {
  it("reviews the head as ronin's own, publishing nothing, and records it when there is nothing to attend", async () => {
    await runInternalReview({ number: 7, key: 'acme/web#7' }, pr);

    expect(reviewPr).toHaveBeenCalledWith(
      expect.objectContaining({ prNumber: pr.number, headSha: pr.headRefOid, own: true, threadHistory: [], mentions: [], canExecute: true }),
    );
    expect(reviewPr.mock.calls[0][0]).not.toHaveProperty('previousSha');
    expect(runAgentTask).not.toHaveBeenCalled();
    expect(setInternalReview).toHaveBeenCalledWith(pr.number, { reviewed: pr.headRefOid });
    expect(statuses().at(-1)).toEqual(['success', 'Sin hallazgos para atender', pr.headRefOid]);
    expect(vi.mocked(repo.code.setStatus).mock.calls.every(([ref, s]) => ref.id === opened.ref.id && s.name === 'ronin/review')).toBe(true);
  });

  it('has ronin attend the critical and important findings and the decisions, not the minor or older ones, and records the head it ends on', async () => {
    const bug = finding();
    const decision = finding({ type: 'decision', title: '¿Es a propósito?' });
    reviewPr.mockResolvedValue({
      findings: [bug, finding({ severity: 'minor' }), finding({ origin: { kind: 'preexisting', note: 'no lo toca' } }), decision],
      scope: { mode: 'full' },
      agentMs: 1,
    });
    let fixed = '';
    runAgentTask.mockImplementation(async () => {
      fixed = repo.code.world.push(PROJECT, 'ronin/7/slice-1', { 'src/a.ts': 'const a = 2;\n' });
    });

    await runInternalReview({ number: 7, key: 'acme/web#7' }, pr);

    expect(runAgentTask).toHaveBeenCalledWith({
      type: 'fix-findings',
      from: 'agent',
      issueNumber: 7,
      issueKey: 'acme/web#7',
      prNumber: pr.number,
      findings: [bug, decision],
    });
    expect(pinReviewedSha).toHaveBeenCalledWith(pr.number, fixed);
    expect(setInternalReview).toHaveBeenCalledWith(pr.number, { reviewed: fixed });
    expect(statuses().at(-1)).toEqual(['success', '2 hallazgos atendidos', fixed]);
  });

  it('reviews only what changed since the last reviewed commit, when it is still around', async () => {
    reviews = { reviewed: { [pr.number]: 'head0' }, failed: {}, seeded: true };

    await runInternalReview({ number: 7, key: 'acme/web#7' }, pr);

    expect(reviewPr).toHaveBeenCalledWith(expect.objectContaining({ previousSha: 'head0' }));
  });

  it('reviews the whole PR when the last reviewed commit is gone', async () => {
    reviews = { reviewed: { [pr.number]: 'head0' }, failed: {}, seeded: true };
    isCommitAvailable.mockResolvedValue(false);

    await runInternalReview({ number: 7, key: 'acme/web#7' }, pr);

    expect(fetchCommit).toHaveBeenCalledWith('head0');
    expect(reviewPr.mock.calls[0][0]).not.toHaveProperty('previousSha');
  });

  it('records a failure on the head without marking the commit failed, and rethrows (#491)', async () => {
    reviewPr.mockRejectedValue(new Error('timeout'));

    await expect(runInternalReview({ number: 7, key: 'acme/web#7' }, pr)).rejects.toThrow('timeout');

    expect(setInternalReview).toHaveBeenCalledWith(pr.number, { failed: pr.headRefOid });
    expect(statuses().at(-1)).toEqual(['success', expect.stringContaining('no corrió'), pr.headRefOid]);
  });

  it("keeps going when its status doesn't go out", async () => {
    repo.code.failures.failNext('setStatus', new IntegrationError('transient', 'GitHub no responde'));

    await runInternalReview({ number: 7, key: 'acme/web#7' }, pr);

    expect(setInternalReview).toHaveBeenCalledWith(pr.number, { reviewed: pr.headRefOid });
  });
});

// #508: without quota it isn't a failure: the head stays due, and its
// status says until when.
describe('runInternalReview without Claude quota', () => {
  it("doesn't start, marks nothing, and leaves a pending status with the reset", async () => {
    gate.wait = new AgentQuotaError('sin cuota', { resetAt: '2099-01-01T05:00:00.000Z', gated: true });

    await expect(runInternalReview({ number: 7, key: 'acme/web#7' }, pr)).rejects.toBeInstanceOf(AgentQuotaError);

    expect(reviewPr).not.toHaveBeenCalled();
    expect(setInternalReview).not.toHaveBeenCalled();
    expect(repo.code.setStatus).not.toHaveBeenCalled();
    expect(gate.posted).toEqual([[pr.number, gate.wait, { sha: pr.headRefOid, context: 'ronin/review' }]]);
    expect(await internalReviewDue(pr)).toBe(true);
  });

  it('cut by the limit, stays due instead of failed, with no green "no corrió"', async () => {
    reviewPr.mockRejectedValueOnce(new AgentQuotaError('limit', { resetAt: '2099-01-01T05:00:00.000Z' }));

    await expect(runInternalReview({ number: 7, key: 'acme/web#7' }, pr)).rejects.toBeInstanceOf(AgentQuotaError);

    expect(setInternalReview).not.toHaveBeenCalled();
    expect(statuses().map(([state]) => state)).toEqual(['pending']);
    expect(gate.posted).toHaveLength(1);
  });
});

describe('the internal review of a staged change (#1220)', () => {
  const ISSUE = { number: 7, key: 'northwind/shoppingcart#7', workId: '3' };
  const STAGED = {
    taskId: '41',
    position: 1,
    branch: 'ronin/7/slice-1',
    base: 'main',
    sha: 'a1',
    lease: null,
    title: 'Parte 1',
    body: 'Cuerpo',
    closes: false,
    review: null,
    presentation: null,
  };

  it('reviews its commit before it has a PR, has its findings fixed where it stays staged, and keeps the commit it ends on', async () => {
    // Arrange
    reviewPr.mockResolvedValue({ findings: [finding(), finding({ severity: 'minor' })], scope: { mode: 'full' }, agentMs: 1 });

    // Act
    await reviewStaged(ISSUE, STAGED);

    // Assert
    expect(reviewPr).toHaveBeenCalledWith(
      expect.objectContaining({
        prNumber: 0,
        staged: true,
        run: { issueNumber: 7, workId: '3', workKey: 'northwind/shoppingcart#7', sliceIndex: 0 },
        headSha: 'a1',
        headRefName: 'ronin/7/slice-1',
        own: true,
      }),
    );
    expect(runAgentTask).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'fix-findings',
        from: 'agent',
        findings: [finding()],
        staged: { taskId: '41', branch: 'ronin/7/slice-1', sliceIndex: 0 },
      }),
    );
    expect(staged.marked).toEqual([['41', { sha: 'b2', failed: false, note: '1 hallazgo atendido' }]]);
    expect(repo.code.setStatus).not.toHaveBeenCalled();
  });

  it('waits without quota, marking nothing, and goes out saying it did not run when it fails', async () => {
    // Arrange
    gate.wait = new AgentQuotaError('sin cuota', { resetAt: '2099-01-01T05:00:00.000Z', gated: true });
    const waited = reviewStaged(ISSUE, STAGED);
    await expect(waited).rejects.toBeInstanceOf(AgentQuotaError);
    expect(staged.marked).toEqual([]);
    gate.wait = null;
    reviewPr.mockRejectedValue(new Error('se cayó'));

    // Act
    await reviewStaged(ISSUE, STAGED);

    // Assert
    expect(staged.marked).toEqual([['41', { sha: 'b2', failed: true, note: expect.stringContaining('no corrió') }]]);
  });

  it('once its PR is open, records it reviewed on its commit, with its status', async () => {
    // Act
    await recordStagedReview(pr.number, { sha: 'b2', failed: false, note: 'Sin hallazgos para atender' });

    // Assert
    expect(pinReviewedSha).toHaveBeenCalledWith(pr.number, 'b2');
    expect(setInternalReview).toHaveBeenCalledWith(pr.number, { reviewed: 'b2' });
    expect(statuses()).toEqual([['success', 'Sin hallazgos para atender', 'b2']]);
  });
});
