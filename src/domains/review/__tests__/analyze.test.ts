import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReviewCandidate, ReviewFinding } from '../types.js';
import type { PresentationRow } from '../present/types.js';

vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart', productRepoPath: '/tmp/repo' }) }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => ({}) }));
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
vi.mock('@platform/host/host.js', () => ({ host: () => ({ exec: async () => ({ stdout: '2\n' }) }) }));
const pinReviewedSha = vi.fn(async (..._args: unknown[]) => {});
vi.mock('@platform/git/worktree.js', () => ({
  isCommitAvailable: async () => true,
  fetchCommit: async () => {},
  pinReviewedSha: (...args: unknown[]) => pinReviewedSha(...args),
}));
const setLastReviewedSha = vi.fn(async (..._args: unknown[]) => {});
vi.mock('@platform/state/local-state.js', () => ({ setLastReviewedSha: (...args: unknown[]) => setLastReviewedSha(...args) }));

const PATCH = '@@ -1,1 +1,3 @@\n const a = 1;\n+const b = 2;\n+const c = 3;';
vi.mock('../present/local-files.js', () => ({
  branchFilesAt: async () => [{ path: 'src/a.ts', status: 'modified', additions: 2, deletions: 0, patch: PATCH }],
}));
const saveFindings = vi.fn(async (..._args: unknown[]) => ({ added: 2, updated: 0, kept: 0, skipped: 0, ids: ['f1', 'f2'] }));
vi.mock('../findings/store.js', () => ({ saveFindings: (...args: unknown[]) => saveFindings(...args) }));

const store = vi.hoisted(() => ({ claimed: true, finished: [] as unknown[][], requested: [] as unknown[][], released: 0 }));
vi.mock('../present/store.js', () => ({
  roninLogin: () => 'ronin-bot',
  claimAnalysis: async () => (store.claimed ? {} : null),
  releaseAnalysis: async () => void store.released++,
  requestPresentation: async (...args: unknown[]) => void store.requested.push(args.slice(1)),
  finishPresentation: async (...args: unknown[]) => void store.finished.push(args.slice(1)),
}));

const reviewPr = vi.fn();
vi.mock('../publish.js', () => ({ reviewPr: (...args: unknown[]) => reviewPr(...args) }));
const getChange = vi.fn();
vi.mock('../code.js', () => ({
  reviewCode: async () => ({ change: (n: number) => n, code: { getChange: (...args: unknown[]) => getChange(...args), actor: {} } }),
  isRonin: (_code: unknown, who: { login?: string } | null) => who?.login === 'ronin-bot',
}));

const { analyzeAsked, reviewExternal } = await import('../analyze.js');
const { AgentQuotaError } = await import('@platform/agents/errors.js');

const finding = (over: Partial<ReviewFinding>): ReviewFinding => ({
  path: 'src/a.ts',
  line: 2,
  type: 'bug',
  severity: 'minor',
  category: 'Lógica',
  title: 'Un título',
  impact: 'Lo que pasa.',
  evidence: [],
  verification: { status: 'reasoned' },
  affectedCode: 'x',
  ...over,
});

const ROW: PresentationRow = {
  repo: 'northwind/shoppingcart',
  pr: 30,
  headSha: 'h2',
  status: 'pending',
  source: 'review',
  data: null,
  error: null,
  requestedBy: 'ana-dev',
  requestedAt: '2026-12-21T10:00:00.000Z',
  finishedAt: null,
  focus: 'los permisos',
  askedIn: 'conv-1',
  since: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(store, { claimed: true, finished: [], requested: [], released: 0 });
  getChange.mockResolvedValue({ branch: 'feature/x', base: 'main', fromFork: false, author: { login: 'ana-dev' } });
});

describe('analyzeAsked', () => {
  it('runs the review with what to look at, and keeps every kind of finding but what was there before (#1244)', async () => {
    // Arrange
    reviewPr.mockResolvedValue({
      findings: [
        finding({ title: 'Un supuesto', kind: 'assumption', focus: true }),
        finding({ title: 'Viejo', origin: { kind: 'preexisting', note: 'ya estaba' } }),
        finding({ title: '¿Así?', type: 'decision', line: 3 }),
      ],
    });

    // Act
    await analyzeAsked(ROW);

    // Assert
    expect(reviewPr).toHaveBeenCalledWith(
      expect.objectContaining({ prNumber: 30, headSha: 'h2', baseRefName: 'main', focus: 'los permisos', canExecute: true, mentions: [] }),
    );
    expect(reviewPr.mock.calls[0]![0]).not.toHaveProperty('byRonin');
    expect(saveFindings).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        origin: 'reading',
        findings: [
          { path: 'src/a.ts', from: 2, to: 2, kind: 'assumption', title: 'Un supuesto', text: 'Lo que pasa.', focus: true },
          { path: 'src/a.ts', from: 3, to: 3, kind: 'decision', title: '¿Así?', text: 'Lo que pasa.' },
        ],
      }),
    );
    expect(store.finished).toEqual([
      [
        { repo: 'northwind/shoppingcart', pr: 30, headSha: 'h2' },
        { data: expect.objectContaining({ left: ['f1', 'f2'], onFocus: ['f1'] }), source: 'review' },
      ],
    ]);
    expect(setLastReviewedSha).toHaveBeenCalledWith(30, 'h2');
  });

  it('reads only what came after the analysis before, and says how many commits it read', async () => {
    // Arrange
    reviewPr.mockResolvedValue({ findings: [] });

    // Act
    await analyzeAsked({ ...ROW, since: 'h1' });

    // Assert
    expect(reviewPr).toHaveBeenCalledWith(expect.objectContaining({ previousSha: 'h1' }));
    expect(store.finished[0]![1]).toMatchObject({ data: { commits: 2, fixed: [], still: [], left: [] } });
  });

  it('does nothing with one another process took', async () => {
    // Arrange
    store.claimed = false;

    // Act
    await analyzeAsked(ROW);

    // Assert
    expect(reviewPr).not.toHaveBeenCalled();
  });

  it('goes back to waiting without quota, and fails with why otherwise', async () => {
    // Arrange
    reviewPr.mockRejectedValueOnce(new AgentQuotaError('sin cuota', { resetAt: '2099-01-01T05:00:00.000Z', gated: true }));
    reviewPr.mockRejectedValueOnce(new Error('el agente no escribió la salida\nmás detalle'));

    // Act
    await expect(analyzeAsked(ROW)).rejects.toThrow('sin cuota');
    await analyzeAsked(ROW);

    // Assert
    expect(store.released).toBe(1);
    expect(store.finished).toEqual([[{ repo: 'northwind/shoppingcart', pr: 30, headSha: 'h2' }, { error: 'el agente no escribió la salida' }]]);
  });

  it('on ronin’s own PR, says so to the review and leaves the automatic one alone', async () => {
    // Arrange
    getChange.mockResolvedValue({ branch: 'ronin/7/slice-1', base: 'main', fromFork: false, author: { login: 'ronin-bot' } });
    reviewPr.mockResolvedValue({ findings: [] });

    // Act
    await analyzeAsked(ROW);

    // Assert
    expect(reviewPr).toHaveBeenCalledWith(expect.objectContaining({ byRonin: true }));
    expect(setLastReviewedSha).not.toHaveBeenCalled();
  });
});

describe('reviewExternal', () => {
  const CANDIDATE: ReviewCandidate = {
    prNumber: 30,
    headRefName: 'feature/x',
    headSha: 'h2',
    baseRefName: 'main',
    threadHistory: [],
    openThreads: [],
    mentions: [],
    canExecute: true,
  };

  it('keeps what it found as an analysis under ronin’s name, publishing nothing, and pins the head', async () => {
    // Arrange
    reviewPr.mockResolvedValue({ findings: [finding({ title: 'Un error', severity: 'important' })] });

    // Act
    const shown = await reviewExternal(CANDIDATE);

    // Assert
    expect(shown).toBe(1);
    expect(store.requested).toEqual([
      [{ repo: 'northwind/shoppingcart', pr: 30, headSha: 'h2', by: 'ronin-bot', source: 'review', again: true, running: true }],
    ]);
    expect(store.finished[0]![1]).toMatchObject({ source: 'review' });
    expect(pinReviewedSha).toHaveBeenCalledWith(30, 'h2');
  });

  it('fails the analysis with why, and throws, when the review fails', async () => {
    // Arrange
    reviewPr.mockRejectedValue(new Error('timeout'));

    // Act
    const run = reviewExternal(CANDIDATE);

    // Assert
    await expect(run).rejects.toThrow('timeout');
    expect(store.finished).toEqual([[{ repo: 'northwind/shoppingcart', pr: 30, headSha: 'h2' }, { error: 'timeout' }]]);
  });
});
