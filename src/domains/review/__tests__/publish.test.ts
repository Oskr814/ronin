import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import type { ReviewInput } from '@platform/integrations/contract/code-review.js';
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

const { runExternalReview, threadTitle, closingState } = await import('../publish.js');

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

// The review it sent, with its comments as lines of the head.
function posted(call = 0): { commitId: string; body: string; comments: Array<{ path: string; line: number; startLine?: number; body: string }> } {
  const [, input, as] = postReview.mock.calls[call] as [ExternalRef, ReviewInput, null];
  expect(as).toBeNull();
  expect(input.verdict).toBe('comment');

  return {
    commitId: input.commitSha!,
    body: input.body,
    comments: (input.comments ?? []).map((c) => ({
      path: c.path,
      line: c.lines.line,
      ...(c.lines.startLine !== undefined ? { startLine: c.lines.startLine } : {}),
      body: c.body,
    })),
  };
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

// Every review body starts with ronin's review marker; most tests only care
// about what follows it.
function bodyAfterMarker(body: string): string {
  const [first, ...rest] = body.split('\n');
  expect(first).toMatch(/^<!-- ronin:review v=2 sha=abc123def /);
  return rest.join('\n');
}

describe('runExternalReview — running the agent', () => {
  it('passes the criteria and an output path outside the worktree, clearing any leftover first', async () => {
    agentWrites({});

    await runExternalReview(candidate);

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

    await expect(runExternalReview(candidate)).rejects.toThrow('no escribió');
    expect(postReview).not.toHaveBeenCalled();
    expect(rm).toHaveBeenLastCalledWith(OUTPUT_DIR, { recursive: true, force: true });
  });

  it('fails the task when the output is not valid JSON', async () => {
    readFile.mockResolvedValue('{ nope');

    await expect(runExternalReview(candidate)).rejects.toThrow();
    expect(postReview).not.toHaveBeenCalled();
  });

  it('propagates an agent failure without publishing anything', async () => {
    runAgentTask.mockRejectedValue(new Error('timeout'));

    await expect(runExternalReview(candidate)).rejects.toThrow('timeout');
    expect(postReview).not.toHaveBeenCalled();
    expect(rm).toHaveBeenLastCalledWith(OUTPUT_DIR, { recursive: true, force: true });
  });
});

describe('runExternalReview — publishing', () => {
  it('posts one COMMENT-only review pinned to the head, with inline comments and a summary body', async () => {
    agentWrites({ findings: [finding(), finding({ path: 'docs/far.md', line: 3, title: 'Fuera' })] });

    await runExternalReview(candidate);

    expect(postReview).toHaveBeenCalledTimes(1);
    expect(postReview.mock.calls[0][0]).toEqual(repo.change(305));
    const review = posted();
    expect(review.commitId).toBe('abc123def');
    expect(review.comments).toHaveLength(1);
    expect(review.comments[0]).toMatchObject({ path: 'src/a.ts', line: 11 });
    expect(review.comments[0].body).toMatch(/^<!-- ronin:finding v=2 type=bug .* criteria=cafebabe00 -->/);
    expect(review.body).not.toContain('## Review de ronin');
    expect(review.body).toContain('así que van aquí y no en la línea');
    expect(review.body).toContain('Fuera');
  });

  it('computes commentable lines against the PR base branch', async () => {
    agentWrites({ findings: [finding()] });

    await runExternalReview(candidate);

    expect(commentableLines).toHaveBeenCalledWith('abc123def', 'develop');
  });

  it('resolves the threads the agent reported as addressed, before posting the review', async () => {
    agentWrites({ resolveThreads: [{ threadId: 'T1', reason: 'arreglado' }] });

    await runExternalReview(candidate);

    expect(resolveReviewThread).toHaveBeenCalledWith(repo.change(305), threadRef('T1'), true, null);
    expect(resolveReviewThread.mock.invocationCallOrder[0]).toBeLessThan(postReview.mock.invocationCallOrder[0]);
  });

  it('keeps going when one thread resolution fails', async () => {
    resolveReviewThread.mockRejectedValueOnce(new Error('graphql'));
    agentWrites({
      resolveThreads: [
        { threadId: 'T1', reason: 'a' },
        { threadId: 'T2', reason: 'b' },
      ],
    });

    await runExternalReview(candidate);

    expect(resolveReviewThread).toHaveBeenCalledTimes(2);
    expect(logError).toHaveBeenCalled();
    expect(postReview).toHaveBeenCalled();
  });

  it("never resolves a thread that is not one of the bot's open threads", async () => {
    agentWrites({ resolveThreads: [{ threadId: 'HUMAN', reason: 'x' }] });

    await runExternalReview(candidate);

    expect(resolveReviewThread).not.toHaveBeenCalled();
  });

  it('closes with the list of still-open threads instead of LGTM', async () => {
    agentWrites({ resolveThreads: [{ threadId: 'T1', reason: 'arreglado' }] });

    await runExternalReview(candidate);

    const review = posted();
    expect(review.comments).toEqual([]);
    expect(bodyAfterMarker(review.body)).toBe('Sin observaciones nuevas; queda 1 abierta:\n\n- [🟡 Otro](https://github.com/x/pull/305#discussion_r2)');
  });

  it('confirms the fixes when every open thread was resolved', async () => {
    agentWrites({
      resolveThreads: [
        { threadId: 'T1', reason: 'a' },
        { threadId: 'T2', reason: 'b' },
      ],
    });

    await runExternalReview(candidate);

    expect(bodyAfterMarker(posted().body)).toBe('✅ Ajustes confirmados, no quedan observaciones pendientes.');
  });

  it('says LGTM only when there was nothing open and nothing new', async () => {
    agentWrites({});

    await runExternalReview({ ...candidate, threadHistory: [], openThreads: [] });

    expect(bodyAfterMarker(posted().body)).toBe('LGTM 🚀');
  });

  it('replies to each mention with mentions neutralized', async () => {
    agentWrites({ mentionReplies: [{ commentId: 42, kind: 'issue', body: 'Revisé lo que pidió @dev' }] });

    await runExternalReview(candidate);

    expect(comment).toHaveBeenCalledWith(repo.change(305), 'Revisé lo que pidió @‍dev', 'review-reply:305:issue:42');
  });

  it('replies to a mention on the diff in its thread', async () => {
    const thread = { ref: threadRef('T7') };
    const threadOf = vi
      .spyOn(repo.code, 'threadOf')
      .mockImplementation(async (_change, comment) => (repo.code.commentNumber(comment) === 43 ? (thread as never) : null));
    agentWrites({ mentionReplies: [{ commentId: 43, kind: 'review', body: 'Hecho' }] });

    await runExternalReview({ ...candidate, mentions: [{ id: 43, kind: 'review' as const, body: '@ronin mirá', reactionsEyes: 0, authorLogin: 'dev' }] });

    expect(threadOf).toHaveBeenCalledWith(repo.change(305), repo.code.commentRef(repo.project, 43));
    expect(replyInThread).toHaveBeenCalledWith(repo.change(305), threadRef('T7'), 'Hecho', null);
    expect(comment).not.toHaveBeenCalled();
  });

  it("signs what it writes when its account is the dev's (personal)", async () => {
    repo = fakeRepo({ actor: { profile: 'personal', identity: { id: '1', login: 'dev' } } });
    vi.spyOn(repo.code, 'review').mockImplementation(postReview);
    agentWrites({ findings: [finding()] });

    await runExternalReview(candidate);

    expect(posted().body).toMatch(/\n---\n🤖 ronin, a pedido de @\S+$/);
    expect(posted().comments[0].body).toMatch(/\n---\n🤖 ronin, a pedido de @\S+$/);
  });

  it('writes without a signature with an account of its own', async () => {
    agentWrites({ findings: [finding()] });

    await runExternalReview(candidate);

    expect(posted().body).not.toContain('🤖 ronin');
    expect(posted().comments[0].body).not.toContain('🤖 ronin');
  });

  it('logs every finding dropped by validation', async () => {
    agentWrites({ findings: [finding({ type: 'nope' }), finding()] });

    await runExternalReview(candidate);

    expect(logInfo).toHaveBeenCalledWith(expect.stringContaining('type inválido'));
    expect(posted().comments).toHaveLength(1);
  });

  it('records a metric for the published review', async () => {
    agentWrites({ findings: [finding()] });

    await runExternalReview(candidate);

    expect(logMetric).toHaveBeenCalledWith(
      'external_review_published',
      expect.objectContaining({ prNumber: 305, findings: 1, inline: 1, outOfDiff: 0, dryRun: false }),
    );
  });
});

describe('runExternalReview — test verification', () => {
  const verified = { status: 'verified', test: { path: 'tests/X.cs', code: 'Assert.True(false);', output: 'FAILED' } };

  it('tells the agent whether it may execute the PR and publishes a verified finding with its test', async () => {
    agentWrites({ findings: [finding({ verification: verified })] });

    await runExternalReview(candidate);

    expect(runAgentTask).toHaveBeenCalledWith(expect.objectContaining({ canExecute: true }));
    expect(posted().comments[0].body).toContain('✅ comprobado con un test que falla');
  });

  it('never publishes a verified finding on a fork', async () => {
    agentWrites({ findings: [finding({ verification: verified })] });

    await runExternalReview({ ...candidate, canExecute: false });

    expect(runAgentTask).toHaveBeenCalledWith(expect.objectContaining({ canExecute: false }));
    expect(posted().comments[0].body).not.toContain('comprobado con un test');
  });
});

describe('runExternalReview — review marker and pin', () => {
  it('starts every review body with the marker carrying the reviewed SHA, mode and criteria', async () => {
    agentWrites({ findings: [finding()] });

    await runExternalReview(candidate);

    expect(posted().body.split('\n')[0]).toBe('<!-- ronin:review v=2 sha=abc123def mode=full criteria=cafebabe00 -->');
  });

  it('pins the reviewed SHA after publishing', async () => {
    agentWrites({});

    await runExternalReview(candidate);

    expect(pinReviewedSha).toHaveBeenCalledWith(305, 'abc123def');
    expect(pinReviewedSha.mock.invocationCallOrder[0]).toBeGreaterThan(postReview.mock.invocationCallOrder[0]);
  });

  it('does not fail the review when the pin fails', async () => {
    pinReviewedSha.mockRejectedValue(new Error('locked'));
    agentWrites({});

    await expect(runExternalReview(candidate)).resolves.toBeUndefined();
    expect(logError).toHaveBeenCalled();
  });
});

describe('runExternalReview — incremental mode', () => {
  const incremental = { ...candidate, previousSha: 'prev999' };

  beforeEach(() => {
    changedLinesSince.mockResolvedValue(new Map([['src/a.ts', new Set([11])]]));
  });

  it('runs in full mode, without computing changed lines, when there is no previous SHA', async () => {
    agentWrites({});

    await runExternalReview(candidate);

    expect(changedLinesSince).not.toHaveBeenCalled();
    expect(runAgentTask).toHaveBeenCalledWith(expect.objectContaining({ scope: { mode: 'full' } }));
  });

  it('gives the agent the previous SHA and the changed lines', async () => {
    agentWrites({});

    await runExternalReview(incremental);

    expect(changedLinesSince).toHaveBeenCalledWith('prev999', 'abc123def', 'develop');
    expect(runAgentTask).toHaveBeenCalledWith(
      expect.objectContaining({ scope: { mode: 'incremental', previousSha: 'prev999', changedLines: 'src/a.ts: 11' }, threadHistory: candidate.threadHistory }),
    );
  });

  it('drops minor findings on reviewed code, keeps them on changed code, and marks the scope', async () => {
    agentWrites({
      findings: [finding({ severity: 'minor', title: 'Nuevo' }), finding({ severity: 'minor', line: 12, title: 'Viejo' })],
    });

    await runExternalReview(incremental);

    const review = posted();
    expect(review.comments).toHaveLength(0);
    expect(review.body).toContain('<summary>1 observación menor</summary>');
    expect(review.body).toContain('Nuevo');
    expect(review.body).not.toContain('Viejo');
    expect(review.body.split('\n')[0]).toContain('mode=incremental');
    expect(logInfo).toHaveBeenCalledWith(expect.stringContaining('descartado por alcance (menor o mejora sobre código ya revisado): Viejo'));
    expect(logMetric).toHaveBeenCalledWith('external_review_published', expect.objectContaining({ mode: 'incremental', findings: 1, droppedByScope: 1 }));
  });

  // Only what's worth a person's time gets a comment: what was already there
  // isn't published, and the minor ones go in one collapsed list.
  it('leaves out what was already there and lists the minor ones collapsed, without comments', async () => {
    agentWrites({
      findings: [
        finding({ title: 'Grave' }),
        finding({ severity: 'minor', line: 11, title: 'Menor' }),
        finding({ origin: { kind: 'preexisting', note: 'el PR no lo toca' }, title: 'De antes' }),
      ],
    });

    await runExternalReview(candidate);

    const review = posted();
    expect(review.comments.map((c: { body: string }) => c.body.includes('Grave'))).toEqual([true]);
    expect(review.body).toContain('<summary>1 observación menor</summary>');
    expect(review.body).not.toContain('De antes');
    expect(logMetric).toHaveBeenCalledWith('external_review_published', expect.objectContaining({ inline: 1, minor: 1, preexisting: 1 }));
  });

  it('says LGTM above the minor list when nothing else came up', async () => {
    agentWrites({ findings: [finding({ severity: 'minor', title: 'Menor' })] });

    await runExternalReview({ ...candidate, threadHistory: [], openThreads: [] });

    const body = bodyAfterMarker(posted().body);
    expect(body.startsWith('LGTM 🚀\n\n<details>')).toBe(true);
    expect(body).toContain('Menor');
  });

  it('closes like a review with nothing new when every finding was dropped', async () => {
    agentWrites({ findings: [finding({ severity: 'minor', line: 12 })] });

    await runExternalReview({ ...incremental, threadHistory: [], openThreads: [] });

    expect(bodyAfterMarker(posted().body)).toBe('LGTM 🚀');
  });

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

    await runExternalReview({ ...incremental, threadHistory: [marked] });

    expect(posted().comments).toEqual([]);
    expect(logMetric).toHaveBeenCalledWith('external_review_published', expect.objectContaining({ droppedAsDuplicate: 1 }));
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
