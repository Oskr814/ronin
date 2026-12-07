import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import type { Db } from '@platform/db/db.js';

// The agent, GitHub and the database are stand-ins: what's checked is what
// ronin gives the agent and what it keeps of its answer.
const runAgentTask = vi.fn();
vi.mock('@platform/agents/agent-task.js', () => ({ runAgentTask: (task: unknown) => runAgentTask(task) }));
const getPrFiles = vi.fn();
vi.mock('@platform/github/github.js', () => ({ getPrFiles: () => getPrFiles() }));
const questions = { getQuestion: vi.fn(), noteQuestionRun: vi.fn(async (..._a: unknown[]) => {}), finishQuestion: vi.fn(async (..._a: unknown[]) => {}) };
vi.mock('../questions.js', () => ({
  getQuestion: (...a: unknown[]) => questions.getQuestion(...a),
  noteQuestionRun: (...a: unknown[]) => questions.noteQuestionRun(...a),
  finishQuestion: (...a: unknown[]) => questions.finishQuestion(...a),
}));
const getPresentation = vi.fn();
const presentationSession = vi.fn();
vi.mock('../store.js', () => ({
  getPresentation: (...a: unknown[]) => getPresentation(...a),
  presentationSession: (...a: unknown[]) => presentationSession(...a),
}));
const locked: string[] = [];
vi.mock('@platform/locks/locks.js', () => ({
  withResourceLock: async (resource: string, _mode: string, fn: () => Promise<void>) => {
    locked.push(resource);
    await fn();
    return true;
  },
}));
vi.mock('@platform/agents/repo-agent.js', () => ({ repoAccount: () => ({ account: 'web', claudeConfigDir: '/nonexistent' }) }));
vi.mock('../transcript.js', () => ({ transcriptOf: () => '=== implement-slice\nPuse 40 por el pedido de bodega.' }));

const { answerQuestion, parseAnswer } = await import('../answer.js');

const DB = {} as Db;
const ENTRY = { productRepo: 'acme/web', productRepoPath: '/tmp/acme' } as RepoEntry;
const FILE = { path: 'src/a.ts', status: 'added', additions: 1, deletions: 0, patch: '@@ -0,0 +1,1 @@\n+export const MAX = 40;' };
const PART = { from: 1, to: 1, name: 'MAX', text: 'El tope.' };
const QUESTION = { id: '7', repo: 'acme/web', pr: 12, headSha: 'h1', path: 'src/a.ts', part: 0, question: '¿Por qué 40?', status: 'pending' };
const answer = (body: unknown) =>
  runAgentTask.mockImplementationOnce(async (task: { outputPath: string; onRun(id: string): Promise<void> }) => {
    await task.onRun('run-9');
    if (body !== null) writeFileSync(task.outputPath, JSON.stringify(body));
    return '';
  });
const ask = (runIds: string[] = []) => withActiveRepo(ENTRY, () => answerQuestion(DB, { repo: 'acme/web', questionId: '7', runIds }));

beforeEach(() => {
  vi.clearAllMocks();
  process.env.WORKTREE_BASE_PATH = mkdtempSync(join(tmpdir(), 'ronin-answer-'));
  questions.getQuestion.mockResolvedValue(QUESTION);
  getPresentation.mockResolvedValue({ source: 'run', data: { files: [{ path: 'src/a.ts', parts: [PART] }] } });
  getPrFiles.mockResolvedValue({ headSha: 'h1', files: [FILE] });
  presentationSession.mockResolvedValue(null);
  locked.length = 0;
});

describe('answering a question about a part', () => {
  it('gives the agent the part, the question, the file’s diff and the transcript, and keeps its answer', async () => {
    let read = '';
    runAgentTask.mockImplementationOnce(async (task: { outputPath: string; diffPath: string; transcriptPath: string; onRun(id: string): Promise<void> }) => {
      await task.onRun('run-9');
      read = `${await readFile(task.diffPath, 'utf8')}|${await readFile(task.transcriptPath, 'utf8')}`;
      writeFileSync(task.outputPath, JSON.stringify({ answer: '  Lo pidió bodega en el issue.  ' }));
      return '';
    });

    await ask(['r1']);

    const task = runAgentTask.mock.calls[0][0] as Record<string, unknown>;
    expect(task).toMatchObject({ part: PART, question: '¿Por qué 40?', source: 'run', headSha: 'h1' });
    expect(read).toBe('### src/a.ts — added, +1 −0\n@@\n          1 +│export const MAX = 40;\n|=== implement-slice\nPuse 40 por el pedido de bodega.');
    expect(questions.noteQuestionRun).toHaveBeenCalledWith(DB, '7', 'run-9');
    expect(questions.finishQuestion).toHaveBeenCalledWith(DB, '7', { answer: 'Lo pidió bodega en el issue.' });
  });

  it('answers as ronin’s reading without a transcript, and without the diff once the PR moved', async () => {
    getPrFiles.mockResolvedValue({ headSha: 'h2', files: [FILE] });
    answer({ answer: 'Es el tope.' });

    await ask();

    const task = runAgentTask.mock.calls[0][0] as Record<string, unknown>;
    expect(task.source).toBe('reading');
    expect(task).not.toHaveProperty('diffPath');
    expect(task).not.toHaveProperty('transcriptPath');
  });

  it('fails the question, without running the agent, when its part is gone', async () => {
    getPresentation.mockResolvedValue({ source: 'run', data: { files: [] } });

    await ask();

    expect(runAgentTask).not.toHaveBeenCalled();
    expect(questions.finishQuestion).toHaveBeenCalledWith(DB, '7', { error: 'esa parte ya no está en la presentación' });
  });

  it('fails the question when the agent leaves no answer', async () => {
    answer(null);

    await ask();

    expect(questions.finishQuestion).toHaveBeenCalledWith(DB, '7', { error: 'el agente no dejó su respuesta' });
  });
});

describe('a question on the session that made the presentation (#841)', () => {
  // The agent kept the presentation's session where the PR's config is.
  const keep = (id: string) => {
    const dir = join(process.env.WORKTREE_BASE_PATH!, 'present-pr-12.agent', 'claude', 'projects', '-present-pr-12');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${id}.jsonl`), '{}');
  };

  it('goes on from a copy of it, in the presentation’s checkout, one question at a time', async () => {
    presentationSession.mockResolvedValue('s-1');
    keep('s-1');
    answer({ answer: 'Lo pidió bodega.' });

    await ask(['r1']);

    const task = runAgentTask.mock.calls[0][0] as { checkoutDir: string; conversation: Record<string, unknown> };
    expect(task.conversation).toMatchObject({ resume: 's-1', fork: true, dir: join(process.env.WORKTREE_BASE_PATH!, 'present-pr-12.agent', 'claude') });
    expect(task.checkoutDir).toBe(join(process.env.WORKTREE_BASE_PATH!, 'present-pr-12'));
    expect(locked).toEqual(['present-pr-12']);
    expect(questions.finishQuestion).toHaveBeenCalledWith(DB, '7', { answer: 'Lo pidió bodega.' });
  });

  it('runs on its own when that session is no longer kept', async () => {
    presentationSession.mockResolvedValue('s-1');
    answer({ answer: 'Es el tope.' });

    await ask();

    const task = runAgentTask.mock.calls[0][0] as Record<string, unknown>;
    expect(task).not.toHaveProperty('conversation');
    expect(task.checkoutDir).toBe(join(process.env.WORKTREE_BASE_PATH!, 'present-answer-7'));
    expect(locked).toEqual([]);
  });
});

describe('parseAnswer', () => {
  it('takes the answer, trimmed and cut, and refuses an empty one', () => {
    const long = parseAnswer(JSON.stringify({ answer: 'x'.repeat(4000) }));

    const empty = () => parseAnswer('{"answer": " "}');

    expect(long).toHaveLength(3000);
    expect(empty).toThrow('no dejó una respuesta');
  });
});
