import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { withActiveRepo, type RepoEntry } from '@platform/agents/repo-context.js';
import type { Db } from '@platform/db/db.js';
import type { PrFile } from '@platform/github/github.js';

// The agent, GitHub and the database are stand-ins: what's checked is what
// ronin gives the agent and what it keeps of its answer.
const runAgentTask = vi.fn();
vi.mock('@platform/agents/agent-task.js', () => ({ runAgentTask: (task: unknown) => runAgentTask(task) }));
const getPrFiles = vi.fn();
vi.mock('@platform/github/github.js', () => ({ getPrFiles: () => getPrFiles(), getPrHead: async () => ({ title: 'Paginar pedidos', body: 'Closes #3' }) }));
const store = {
  startPresentation: vi.fn(async (..._a: unknown[]) => {}),
  addPresentationRun: vi.fn(async (..._a: unknown[]) => {}),
  finishPresentation: vi.fn(async (..._a: unknown[]) => {}),
};
vi.mock('../store.js', () => ({
  startPresentation: (...a: unknown[]) => store.startPresentation(...a),
  addPresentationRun: (...a: unknown[]) => store.addPresentationRun(...a),
  finishPresentation: (...a: unknown[]) => store.finishPresentation(...a),
}));
const transcriptOf = vi.fn();
vi.mock('../transcript.js', () => ({ transcriptOf: (ids: string[]) => transcriptOf(ids) }));

const { presentPr, secondPass } = await import('../present.js');

const FILE: PrFile = { path: 'src/a.ts', status: 'added', additions: 2, deletions: 0, patch: '@@ -0,0 +1,2 @@\n+export const a = 1;\n+export const b = 2;' };
const ENTRY = { productRepo: 'acme/web', productRepoPath: '/tmp/acme' } as RepoEntry;
const DB = {} as Db;
const KEY = { repo: 'acme/web', pr: 7, headSha: 'h1' };
const part = (from: number, to: number) => ({ from, to, name: `líneas ${from}–${to}`, text: 'Una constante.' });
// What each run was given to read: whose story, the diff, the transcript.
let given: string[] = [];
// The folder each run's output went in (#479).
let outDirs: string[] = [];
const answer = (...bodies: unknown[]) => {
  for (const body of bodies) {
    runAgentTask.mockImplementationOnce(
      async (task: {
        outputPath: string;
        diffPath: string;
        transcriptPath?: string;
        source: string;
        onRun(id: string): Promise<void>;
        conversation?: { onSession(id: string): Promise<void> };
      }) => {
        await task.onRun(`run-${runAgentTask.mock.calls.length}`);
        await task.conversation?.onSession(`s-${runAgentTask.mock.calls.length}`);
        outDirs.push(dirname(dirname(task.outputPath)));
        given.push(`${task.source}|${await readFile(task.diffPath, 'utf8')}|${task.transcriptPath ? await readFile(task.transcriptPath, 'utf8') : ''}`);
        if (body !== null) writeFileSync(task.outputPath, JSON.stringify(body));
        return '';
      },
    );
  }
};
const present = (runIds: string[] = []) => withActiveRepo(ENTRY, () => presentPr(DB, { ...KEY, runIds }));

beforeEach(() => {
  vi.clearAllMocks();
  given = [];
  outDirs = [];
  process.env.WORKTREE_BASE_PATH = mkdtempSync(join(tmpdir(), 'ronin-present-'));
  getPrFiles.mockResolvedValue({ headSha: 'h1', files: [FILE] });
  transcriptOf.mockReturnValue('=== implement-slice\nDecidí exportar las dos.');
});

describe('presenting a PR', () => {
  it('tells ronin’s own from its runs, with the diff numbered, and keeps a full presentation', async () => {
    answer({ summary: ['Dos constantes.'], files: [{ path: 'src/a.ts', summary: 'Las constantes.', parts: [part(1, 2)] }] });

    await present(['r1']);

    expect(transcriptOf).toHaveBeenCalledWith(['r1']);
    expect(store.startPresentation).toHaveBeenCalledWith(DB, KEY, 'run');
    expect(runAgentTask).toHaveBeenCalledTimes(1);
    expect(store.finishPresentation).toHaveBeenCalledWith(DB, KEY, {
      data: expect.objectContaining({ summary: ['Dos constantes.'], lines: 2, covered: 2 }),
      session: 's-1',
    });
    expect(store.addPresentationRun).toHaveBeenCalledWith(DB, KEY, 'run-1');
    expect(given[0]).toContain('run|### src/a.ts — added, +2 −0');
    // Its own folder right under the worktrees: no parent of root's only for the agent to get through.
    expect(outDirs).toEqual([process.env.WORKTREE_BASE_PATH]);
    expect(given[0]).toContain('|=== implement-slice\nDecidí exportar las dos.');
  });

  it('asks a second pass for what was left unexplained, and keeps the better one', async () => {
    answer(
      { summary: ['Primera.'], files: [{ path: 'src/a.ts', parts: [part(1, 1)] }] },
      { summary: ['Segunda.'], files: [{ path: 'src/a.ts', parts: [part(1, 2)] }] },
    );

    await present();

    const second = runAgentTask.mock.calls[1][0] as { source: string; previous: { path: string; missing: string } };
    expect(store.startPresentation).toHaveBeenCalledWith(DB, KEY, 'reading');
    expect(transcriptOf).not.toHaveBeenCalled();
    expect(second.previous.missing).toBe('src/a.ts: 2');
    expect(store.finishPresentation).toHaveBeenCalledWith(DB, KEY, { data: expect.objectContaining({ summary: ['Segunda.'], covered: 2 }), session: 's-2' });
  });

  it('keeps the first when the second pass leaves nothing', async () => {
    answer({ summary: ['Primera.'], files: [{ path: 'src/a.ts', parts: [part(1, 1)] }] }, null);

    await present();

    expect(store.finishPresentation).toHaveBeenCalledWith(DB, KEY, {
      data: expect.objectContaining({ summary: ['Primera.'], covered: 1, lines: 2 }),
      session: 's-1',
    });
  });

  it('fails, without running the agent, when the head moved', async () => {
    getPrFiles.mockResolvedValue({ headSha: 'h2', files: [FILE] });

    await present();

    expect(runAgentTask).not.toHaveBeenCalled();
    expect(store.finishPresentation).toHaveBeenCalledWith(DB, KEY, { error: 'llegó un commit nuevo mientras se armaba: vuelve a presentarlo' });
  });

  it('asks a second pass only when more than a few loose lines are missing', () => {
    const cases = [
      { lines: 68, covered: 67 },
      { lines: 100, covered: 97 },
      { lines: 100, covered: 96 },
      { lines: 20, covered: 18 },
      { lines: 0, covered: 0 },
    ];

    const asked = cases.map(secondPass);

    expect(asked).toEqual([false, false, true, true, false]);
  });
});
