import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import { fakeRepo } from './code-fake.js';

const mkdir = vi.fn();
const readFile = vi.fn();
const rm = vi.fn();
const writeFile = vi.fn();
vi.mock('node:fs/promises', () => ({ mkdir, readFile, rm, writeFile }));

const runAgentTask = vi.fn();
vi.mock('@platform/agents/agent-task.js', () => ({ runAgentTask }));

// The PR's code integration (#970): what the review writes there, as the connection.
let repo: ReturnType<typeof fakeRepo>;
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => repo }));
const postReview = vi.fn();
const resolveReviewThread = vi.fn();
const replyInThread = vi.fn();
const comment = vi.fn();

vi.mock('@platform/agents/repo-context.js', () => ({
  activeRepo: () => ({ productRepo: 'northwind/shoppingcart', productRepoPath: '/tmp/repo', worktreeBasePath: '/tmp/wt' }),
}));

const loadReviewCriteria = vi.fn();
vi.mock('../criteria.js', () => ({ loadReviewCriteria }));

const commentableLines = vi.fn();
const changedLinesSince = vi.fn();
const diffContext = vi.fn();
vi.mock('../scope.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../scope.js')>()),
  commentableLines,
  changedLinesSince,
  diffContext,
}));

const pinReviewedSha = vi.fn();
vi.mock('@platform/git/worktree.js', () => ({ pinReviewedSha }));

const logInfo = vi.fn();
const logError = vi.fn();
const logMetric = vi.fn();
vi.mock('@platform/logger.js', () => ({ log: { info: logInfo, error: logError, metric: logMetric } }));

const { ActionRefused } = await import('@platform/actions/catalog.js');
const { reviewPr, runExternalReview, threadTitle, closingState } = await import('../publish.js');

const OUTPUT_DIR = '/tmp/wt/external-review-out/305-abc123def';
const OUTPUT_PATH = `${OUTPUT_DIR}/findings.json`;

const threadRef = (id: string): ExternalRef => ({ connectionId: 'conn-code', kind: 'thread', id });

const openThreads = [
  { id: 'T1', ref: threadRef('T1'), body: '<!-- marker -->\n### 🟠 **Carrera en X**\n...', url: 'https://github.com/x/pull/305#discussion_r1' },
  { id: 'T2', ref: threadRef('T2'), body: '### 🟡 **Otro**', url: 'https://github.com/x/pull/305#discussion_r2' },
];

const historyEntry = { isResolved: false, isOutdated: false, path: null, line: null, originalLine: null, replies: [], thumbsUp: 0, thumbsDown: 0 };

const candidate = {
  prNumber: 305,
  headRefName: 'feat/x',
  headSha: 'abc123def',
  baseRefName: 'develop',
  threadHistory: openThreads.map((t) => ({ ...t, ...historyEntry })),
  openThreads,
  canExecute: true,
  mentions: [{ id: 42, kind: 'issue' as const, body: '@ronin mirá', reactionsEyes: 0, authorLogin: 'dev' }],
};

function finding(overrides: Record<string, unknown> = {}) {
  return {
    path: 'src/a.ts',
    line: 11,
    type: 'bug',
    severity: 'important',
    category: 'Bug',
    title: 'Hallazgo',
    scenario: { steps: ['A', 'B'], result: 'pasa C' },
    impact: 'Rompe algo.',
    evidence: [],
    verification: { status: 'reasoned' },
    affectedCode: 'x();',
    ...overrides,
  };
}

function agentWrites(output: unknown) {
  readFile.mockResolvedValue(JSON.stringify(output));
}

beforeEach(() => {
  vi.clearAllMocks();
  repo = fakeRepo();
  vi.spyOn(repo.code, 'review').mockImplementation(postReview);
  vi.spyOn(repo.code, 'resolveThread').mockImplementation(resolveReviewThread);
  vi.spyOn(repo.code, 'reply').mockImplementation(replyInThread);
  vi.spyOn(repo.code, 'comment').mockImplementation(comment);
  loadReviewCriteria.mockResolvedValue({ text: '# Criterio', common: '# Común', agents: [], blobHash: 'cafebabe00' });
  diffContext.mockResolvedValue({ mergeBase: 'mb1', stat: ' src/a.ts | 2 +-' });
  commentableLines.mockResolvedValue(new Map([['src/a.ts', new Set([10, 11, 12])]]));
  runAgentTask.mockResolvedValue('');
  mkdir.mockResolvedValue(undefined);
  rm.mockResolvedValue(undefined);
  writeFile.mockResolvedValue(undefined);
  postReview.mockResolvedValue({ connectionId: 'conn-code', kind: 'review', id: 'r1' });
  resolveReviewThread.mockResolvedValue(undefined);
  replyInThread.mockResolvedValue({ connectionId: 'conn-code', kind: 'comment', id: 'c1' });
  comment.mockResolvedValue({ connectionId: 'conn-code', kind: 'comment', id: 'c2' });
  pinReviewedSha.mockResolvedValue(undefined);
});

describe('reviewPr — running the agent', () => {
  it('passes the criteria and an output path outside the worktree, clearing any leftover first', async () => {
    agentWrites({});

    await reviewPr(candidate);

    // A directory of its own: the agent's user writes only there.
    expect(mkdir).toHaveBeenCalledWith(OUTPUT_DIR, { recursive: true });
    expect(rm).toHaveBeenCalledWith(OUTPUT_DIR, { recursive: true, force: true });
    expect(rm.mock.invocationCallOrder[0]).toBeLessThan(runAgentTask.mock.invocationCallOrder[0]);
    expect(runAgentTask).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'review-pr',
        decide: 'person',
        prNumber: 305,
        headSha: 'abc123def',
        criteria: expect.objectContaining({ text: '# Criterio' }),
        diff: { mergeBase: 'mb1', stat: ' src/a.ts | 2 +-' },
        outputPath: OUTPUT_PATH,
        agentsPath: '/tmp/wt/external-review-out/305-abc123def.agents.json',
      }),
    );
    expect(diffContext).toHaveBeenCalledWith(305, 'abc123def', 'develop');
  });

  it('fails the task when the agent wrote no output, and still cleans up', async () => {
    readFile.mockRejectedValue(new Error('ENOENT'));

    await expect(reviewPr(candidate)).rejects.toThrow('no escribió');
    expect(postReview).not.toHaveBeenCalled();
    expect(rm).toHaveBeenLastCalledWith(OUTPUT_DIR, { recursive: true, force: true });
  });

  it('fails the task when the output is not valid JSON', async () => {
    readFile.mockResolvedValue('{ nope');

    await expect(reviewPr(candidate)).rejects.toThrow();
    expect(postReview).not.toHaveBeenCalled();
  });

  it('propagates an agent failure without publishing anything', async () => {
    runAgentTask.mockRejectedValue(new Error('timeout'));

    await expect(reviewPr(candidate)).rejects.toThrow('timeout');
    expect(postReview).not.toHaveBeenCalled();
    expect(rm).toHaveBeenLastCalledWith(OUTPUT_DIR, { recursive: true, force: true });
  });
});

describe('reviewPr — incremental mode', () => {
  const incremental = { ...candidate, previousSha: 'prev999' };

  beforeEach(() => {
    changedLinesSince.mockResolvedValue(new Map([['src/a.ts', new Set([11])]]));
  });

  it('runs in full mode, without computing changed lines, when there is no previous SHA', async () => {
    agentWrites({});

    await reviewPr(candidate);

    expect(changedLinesSince).not.toHaveBeenCalled();
    expect(runAgentTask).toHaveBeenCalledWith(expect.objectContaining({ scope: { mode: 'full' } }));
  });

  it('gives the agent the previous SHA and the changed lines', async () => {
    agentWrites({});

    await reviewPr(incremental);

    expect(changedLinesSince).toHaveBeenCalledWith('prev999', 'abc123def', 'develop');
    expect(runAgentTask).toHaveBeenCalledWith(
      expect.objectContaining({ scope: { mode: 'incremental', previousSha: 'prev999', changedLines: 'src/a.ts: 11' }, threadHistory: candidate.threadHistory }),
    );
  });

  it('drops minor findings on reviewed code and keeps them on changed code', async () => {
    agentWrites({
      findings: [finding({ severity: 'minor', title: 'Nuevo' }), finding({ severity: 'minor', line: 12, title: 'Viejo' })],
    });

    const run = await reviewPr(incremental);

    expect(run.findings.map((f) => f.title)).toEqual(['Nuevo']);
    expect(run.scope.mode).toBe('incremental');
    expect(logInfo).toHaveBeenCalledWith(expect.stringContaining('descartado por alcance (menor o mejora sobre código ya revisado): Viejo'));
  });

  // Only what's worth a person's time gets a comment: what was already there
  // isn't published, and the minor ones go in one collapsed list.

  it('drops a finding that repeats an open thread', async () => {
    const marked = {
      ...historyEntry,
      id: 'T9',
      ref: threadRef('T9'),
      body: '<!-- ronin:finding v=2 type=bug severity=important category=bug -->\n### x',
      path: 'src/a.ts',
      line: 12,
    };
    agentWrites({ findings: [finding()] });

    const run = await reviewPr({ ...incremental, threadHistory: [marked] });

    expect(run.findings).toEqual([]);
    expect(run.droppedAsDuplicate).toHaveLength(1);
  });
});

describe('reviewPr — findings confirmed before it ends (#1470)', () => {
  const confirmWith = async (raw: Record<string, unknown>, show = vi.fn(async () => true), over = {}) => {
    agentWrites({});
    let answer: unknown;
    runAgentTask.mockImplementation(async (task: { confirm(f: Record<string, unknown>): Promise<unknown> }) => {
      answer = await task.confirm(raw).catch((error: unknown) => error);
    });
    await reviewPr({ ...candidate, ...over }, show);

    return { answer, show };
  };

  it('shows a valid one while the agent still runs', async () => {
    const { answer, show } = await confirmWith(finding());

    expect(answer).toEqual({ shown: true });
    expect(show).toHaveBeenCalledWith(expect.objectContaining({ title: 'Hallazgo', path: 'src/a.ts', line: 11 }));
  });

  it('refuses an invalid one with why, and the review goes on', async () => {
    const { answer, show } = await confirmWith(finding({ path: '../fuera.ts' }));

    expect(answer).toBeInstanceOf(ActionRefused);
    expect((answer as Error).message).toContain('path no es una ruta relativa');
    expect(show).not.toHaveBeenCalled();
  });

  it('doesn’t show what was there before the change, nor what the scope leaves out', async () => {
    const before = await confirmWith(finding({ origin: { kind: 'preexisting', note: 'ya estaba' } }));
    changedLinesSince.mockResolvedValue(new Map([['src/a.ts', new Set([11])]]));
    const reviewed = await confirmWith(
      finding({ severity: 'minor', line: 12 }),
      vi.fn(async () => true),
      { previousSha: 'prev999' },
    );

    expect([before.answer, reviewed.answer]).toEqual([{ shown: false }, { shown: false }]);
    expect(before.show).not.toHaveBeenCalled();
    expect(reviewed.show).not.toHaveBeenCalled();
  });

  it('gives the run no way to show them when nobody asked for it (the internal review)', async () => {
    agentWrites({});

    await reviewPr(candidate);

    expect(runAgentTask.mock.calls[0]![0]).not.toHaveProperty('confirm');
  });
});

describe('runExternalReview — dry run', () => {
  it('writes everything to a Markdown file and publishes nothing', async () => {
    agentWrites({
      findings: [finding()],
      resolveThreads: [{ threadId: 'T1', reason: 'arreglado' }],
      mentionReplies: [{ commentId: 42, kind: 'issue', body: 'ok' }],
    });

    await runExternalReview(candidate, { dryRun: { outFile: 'logs/dry-run/305.md' } });

    expect(postReview).not.toHaveBeenCalled();
    expect(resolveReviewThread).not.toHaveBeenCalled();
    expect(replyInThread).not.toHaveBeenCalled();
    expect(comment).not.toHaveBeenCalled();
    expect(writeFile).toHaveBeenCalledTimes(1);
    const [file, content] = writeFile.mock.calls[0];
    expect(file).toBe('logs/dry-run/305.md');
    expect(content).toContain('# Dry-run: PR #305 @ abc123d');
    expect(content).toContain('## Comentario en `src/a.ts:11`');
    expect(content).toContain('T1: arreglado');
    expect(content).toContain('## Respuesta a la mención 42');
    expect(content).toContain('- Modo: completo');
    expect(pinReviewedSha).not.toHaveBeenCalled();
  });

  it('lists the mode and what the scope rules dropped', async () => {
    changedLinesSince.mockResolvedValue(new Map([['src/a.ts', new Set([11])]]));
    agentWrites({ findings: [finding({ severity: 'minor', line: 12, title: 'Viejo' })] });

    await runExternalReview({ ...candidate, previousSha: 'prev999' }, { dryRun: { outFile: 'x.md' } });

    const content = writeFile.mock.calls[0][1] as string;
    expect(content).toContain('- Modo: incremental desde `prev999` (1 líneas cambiadas en 1 archivos)');
    expect(content).toContain('  - Viejo — menor o mejora sobre código ya revisado');
  });
});

describe('helpers', () => {
  it('threadTitle takes the first heading of a bot thread', () => {
    expect(threadTitle('<!-- m -->\n### 🟠 **Carrera en X**\nmore')).toBe('🟠 Carrera en X');
    expect(threadTitle('sin heading')).toBe('Observación abierta');
  });

  it('closingState falls back to the PR URL when a thread has no link', () => {
    expect(closingState([{ id: 'T', body: '### A' }], new Set(), 'https://pr')).toEqual({ open: [{ url: 'https://pr', title: 'A' }] });
  });
});
