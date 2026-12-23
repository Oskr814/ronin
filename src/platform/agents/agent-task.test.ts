import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AgentIntegration, AgentResult } from '../integrations/contract/agent.js';
import type { AgentTask, PreparedTask } from './agent-task.js';
import { useTestDb } from '@platform/db/use-test-db.js';

// The quota registry and the repo's state are in the database (#831).
const testDb = useTestDb(['quotas', 'repo_state']);

vi.mock('../config/config.js', () => ({
  config: { worktreeBaseRef: 'origin/main' },
  agentModelFor: (taskType: string) => `model-for-${taskType}`,
  agentEffortFor: (taskType: string) => `effort-for-${taskType}`,
  levelFor: () => 'balanced',
}));

const activeRepo = vi.fn();
vi.mock('./repo-context.js', () => ({
  activeRepo: (...args: unknown[]) => activeRepo(...args),
  // No work delegated with its own model (#1137): runs read none.
  currentRepo: () => null,
}));

const ensureWorktree = vi.fn();
const ensureExternalReviewWorktree = vi.fn();
const removeExternalReviewWorktree = vi.fn();
const ensureTrustedFixWorktree = vi.fn();
const removeTrustedFixWorktree = vi.fn();
vi.mock('../git/worktree.js', () => ({
  ensureWorktree: (...args: unknown[]) => ensureWorktree(...args),
  ensureExternalReviewWorktree: (...args: unknown[]) => ensureExternalReviewWorktree(...args),
  removeExternalReviewWorktree: (...args: unknown[]) => removeExternalReviewWorktree(...args),
  ensureTrustedFixWorktree: (...args: unknown[]) => ensureTrustedFixWorktree(...args),
  removeTrustedFixWorktree: (...args: unknown[]) => removeTrustedFixWorktree(...args),
}));

const runAgent = vi.fn();
// Which agent the repo's is: Claude's, unless a test says (#921).
const agentKind = vi.hoisted(() => ({ as: undefined as { kind: string; projectFiles: readonly string[] } | undefined }));
vi.mock('./repo-agent.js', async (importOriginal) => {
  const { agentOf } = await import('./testing.js');
  return {
    ...(await importOriginal<typeof import('./repo-agent.js')>()),
    repoAgent: () => agentOf((task, workspace) => runAgent(task, workspace), agentKind.as),
  };
});

const rm = vi.fn();
const writeFile = vi.fn();
vi.mock('node:fs/promises', () => ({
  rm: (...args: unknown[]) => rm(...args),
  writeFile: (...args: unknown[]) => writeFile(...args),
}));

const findGuidelines = vi.fn(async (_dir: string, _ref?: string): Promise<string[]> => []);
vi.mock('./guidelines.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('./guidelines.js')>()), findGuidelines }));

// No database by default, as getDb does without one: it throws.
const noDb = (): unknown => {
  throw new Error('sin base');
};
const getDb = vi.fn(noDb);
vi.mock('../db/db.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../db/db.js')>()), getDb: () => getDb() }));
vi.mock('../integrations/registry/credentials.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../integrations/registry/credentials.js')>()),
  workspaceOf: async () => ({ slug: 'tienda' }),
}));
const currentInstructions = vi.fn(async () => [
  { workspace: 'tienda', skill: 'implement', version: 3, text: 'Usa los componentes del paquete de UI.', by: 'ana', at: '' },
]);
vi.mock('./skills.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./skills.js')>()),
  currentInstructions: () => currentInstructions(),
}));

// What the agent left running, killed when the run ends (#1066).
const killRunLeftovers = vi.fn((_mark: string): number[] => []);
vi.mock('./leftovers.js', () => ({ killRunLeftovers: (mark: string) => killRunLeftovers(mark) }));
// Who cancels the run, if anyone (#1192).
const cancel = vi.hoisted(() => ({ by: null as string | null, left: { commits: 1, files: 0 } }));
vi.mock('./cancel.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./cancel.js')>()),
  watchCancel: () => ({ signal: new AbortController().signal, by: () => cancel.by, stop: () => {} }),
  leftBehind: async () => cancel.left,
}));

const { runAgentTask, runOn, sessionOf } = await import('./agent-task.js');
const { AgentQuotaError, AgentTimeoutError } = await import('./errors.js');
const { IntegrationError } = await import('../integrations/contract/errors.js');
const { actorOf } = await import('../integrations/contract/common.js');
const { resetTickMetrics, getTickAgentMetrics } = await import('./metrics.js');

// A task as a feature's prompts.ts hands it over, with what it prepares
// given verbatim.
function task(fields: Omit<AgentTask, 'prepare'>, prepared: Partial<PreparedTask> = {}): AgentTask {
  return { ...fields, prepare: async () => ({ branch: 'ronin/228/slice-1', prompt: 'the prompt', checkout: { kind: 'branch' }, ...prepared }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  activeRepo.mockReturnValue({ productRepo: 'contoso/contoso', productRepoPath: '/tmp/repo', worktreeBasePath: '/tmp/worktrees' });
  ensureWorktree.mockResolvedValue('/tmp/worktree');
  ensureExternalReviewWorktree.mockResolvedValue('/tmp/worktree');
  removeExternalReviewWorktree.mockResolvedValue(undefined);
  ensureTrustedFixWorktree.mockResolvedValue('/tmp/worktree');
  removeTrustedFixWorktree.mockResolvedValue(undefined);
  runAgent.mockResolvedValue(undefined);
  rm.mockResolvedValue(undefined);
  writeFile.mockResolvedValue(undefined);
});

describe("a workshop's session", () => {
  it('is the one the run goes on with, or a copy of it that leaves it as it was (#1220)', async () => {
    // Arrange
    const onSession = vi.fn(async () => {});
    const kept = { resume: 's-1', dir: '/tmp/w.agent/claude', onSession };
    const base = { branch: 'b', prompt: '', checkout: { kind: 'pr-branch' as const } };

    // Act
    const same = sessionOf(base, kept);
    const copy = sessionOf({ ...base, forkSession: true }, kept);
    await copy.onSession('s-2');

    // Assert
    expect(same).toBe(kept);
    expect(copy).toMatchObject({ resume: 's-1', fork: true, dir: '/tmp/w.agent/claude' });
    expect(onSession).not.toHaveBeenCalled();
  });
});

describe("runAgentTask — a conversation's run (#841)", () => {
  it('resumes the session it is given, in the directory that keeps it, and tells the one it ends with', async () => {
    const onSession = vi.fn(async () => {});
    runAgent.mockImplementationOnce(async (t: { onStats?: (s: { sessionId: string }) => void }) => {
      t.onStats?.({ sessionId: 's-2' });
      return 'ok';
    });

    await runAgentTask(
      task({ type: 'portal-request' }, { checkout: { kind: 'dir', dir: '/tmp/p' }, conversation: { resume: 's-1', dir: '/tmp/p.agent/claude', onSession } }),
    );

    expect(runAgent.mock.calls[0][0].session).toEqual({ resume: 's-1', dir: '/tmp/p.agent/claude' });
    expect(onSession).toHaveBeenCalledWith('s-2');
  });

  it('keeps the session of a run cut by the quota or its time, not of one that failed (#950)', async () => {
    const onSession = vi.fn(async () => {});
    const cut = (error: Error) => async (t: { onStats?: (s: { sessionId: string }) => void }) => {
      t.onStats?.({ sessionId: 's-cut' });
      throw error;
    };
    runAgent
      .mockImplementationOnce(cut(new IntegrationError('quota_exhausted', 'sin cuota', { resetAt: new Date() })))
      .mockImplementationOnce(cut(new AgentTimeoutError('pasó su tiempo')))
      .mockImplementationOnce(cut(new Error('boom')));
    const run = () =>
      runAgentTask(
        task({ type: 'portal-request' }, { checkout: { kind: 'dir', dir: '/tmp/p' }, conversation: { resume: null, dir: '/tmp/p.agent/claude', onSession } }),
      );

    await expect(run()).rejects.toBeInstanceOf(AgentQuotaError);
    await expect(run()).rejects.toBeInstanceOf(AgentTimeoutError);
    await expect(run()).rejects.toThrow('boom');

    expect(onSession.mock.calls).toEqual([['s-cut'], ['s-cut']]);
  });

  it('tells a run that the one before was cut, and that its work is still there', async () => {
    await runAgentTask(
      task(
        { type: 'implement-slice' },
        { checkout: { kind: 'dir', dir: '/tmp/p' }, conversation: { resume: 's-1', interrupted: true, dir: '/tmp/p.agent/claude', onSession: async () => {} } },
      ),
    );

    expect(runAgent.mock.calls[0][0].prompt).toMatch(/^the prompt[\s\S]*La corrida anterior de esta tarea se cortó/);
  });

  it('starts a new session when there is none to resume, and a run without a conversation keeps none', async () => {
    await runAgentTask(
      task(
        { type: 'portal-request' },
        { checkout: { kind: 'dir', dir: '/tmp/p' }, conversation: { resume: null, dir: '/tmp/p.agent/claude', onSession: async () => {} } },
      ),
    );
    await runAgentTask(task({ type: 'portal-request' }, { checkout: { kind: 'dir', dir: '/tmp/p' } }));

    expect(runAgent.mock.calls[0][0].session).toEqual({ dir: '/tmp/p.agent/claude' });
    expect(runAgent.mock.calls[1][0].session).toBeUndefined();
  });
});

describe('runAgentTask — guidelines (#739)', () => {
  it('names the product’s guidelines to a run that changes code, the app’s first', async () => {
    findGuidelines.mockResolvedValueOnce(['AGENTS.md', 'apps/api/AGENTS.md', 'apps/web/DESIGN.md']);

    await runAgentTask(task({ type: 'portal-request', issueNumber: 1 }, { checkout: { kind: 'dir', dir: '/tmp/p' }, appPath: 'apps/web' }));

    const prompt: string = runAgent.mock.calls[0][0].prompt;
    expect(prompt.startsWith('the prompt\n\nLos lineamientos del repositorio')).toBe(true);
    expect(prompt.indexOf('apps/web/DESIGN.md')).toBeLessThan(prompt.indexOf('apps/api/AGENTS.md'));
    expect(findGuidelines).toHaveBeenCalledWith('/tmp/p', undefined);
  });

  it('reads them from the base for a PR someone else opened', async () => {
    findGuidelines.mockResolvedValueOnce(['DESIGN.md']);

    await runAgentTask(task({ type: 'review-pr', prNumber: 9 }, { checkout: { kind: 'untrusted-pr-head', prNumber: 9, sha: 'abc' } }));

    expect(findGuidelines).toHaveBeenCalledWith('/tmp/worktree', 'origin/main');
    expect(runAgent.mock.calls[0][0].prompt).toContain('git show origin/main:<ruta>');
  });

  it('says nothing of them to a run that doesn’t touch code', async () => {
    await runAgentTask(task({ type: 'write-update' }, { checkout: { kind: 'dir', dir: '/tmp/novedades' } }));

    expect(findGuidelines).not.toHaveBeenCalled();
    expect(runAgent.mock.calls[0][0].prompt).toBe('the prompt');
  });
});

describe('runAgentTask — the workspace’s instructions (#739)', () => {
  it('adds the ones of the task’s skill and every run’s', async () => {
    // A database only skills.ts reads (mocked); the quota gate finds none and goes on.
    getDb.mockImplementation(() => ({ selectFrom: () => ({ selectAll: () => ({ where: () => ({ executeTakeFirst: async () => undefined }) }) }) }));

    try {
      await runAgentTask(task({ type: 'implement-slice', issueNumber: 228 }));
    } finally {
      getDb.mockImplementation(noDb);
    }

    expect(runAgent.mock.calls[0][0].prompt).toContain('Para la skill implement:\nUsa los componentes del paquete de UI.');
  });

  it("when the workspace's instructions can't be read, runs as before", async () => {
    await runAgentTask(task({ type: 'implement-slice', issueNumber: 228 }));

    expect(runAgent.mock.calls[0][0].prompt).toBe('the prompt');
  });
});

describe('runAgentTask — checkout', () => {
  it('runs on a ronin worktree of its branch, from the base branch it gives', async () => {
    await runAgentTask(task({ type: 'implement-slice', issueNumber: 228 }, { checkout: { kind: 'branch', baseBranch: 'origin/develop' } }));

    expect(ensureWorktree).toHaveBeenCalledWith('ronin/228/slice-1', 'origin/develop');
    expect(runAgent.mock.calls[0][1].path).toBe('/tmp/worktree');
    expect(runAgent.mock.calls[0][0].prompt).toBe('the prompt');
  });

  it('runs in a checkout the caller already set up, or one a function brings up to date', async () => {
    await runAgentTask(task({ type: 'prototype', issueNumber: 1 }, { checkout: { kind: 'dir', dir: '/tmp/prototype' } }));
    expect(runAgent.mock.calls[0][1].path).toBe('/tmp/prototype');

    await runAgentTask(task({ type: 'write-update' }, { checkout: { kind: 'dir', dir: async () => '/tmp/novedades' } }));
    expect(runAgent.mock.calls[1][1].path).toBe('/tmp/novedades');
    expect(ensureWorktree).not.toHaveBeenCalled();
  });

  it("returns runAgent's result so the caller can read the RONIN_STATUS marker", async () => {
    runAgent.mockResolvedValueOnce('Opened PR #42.\nRONIN_STATUS: done');

    expect(await runAgentTask(task({ type: 'fix-issue', issueNumber: 228 }))).toBe('Opened PR #42.\nRONIN_STATUS: done');
  });

  it('marks what the agent starts with its run, and kills what it left running when the run ends, however it ends (#1066)', async () => {
    // Arrange
    runAgent.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('boom'));

    // Act
    await runAgentTask(task({ type: 'fix-issue', issueNumber: 228 }));
    await expect(runAgentTask(task({ type: 'fix-issue', issueNumber: 228 }))).rejects.toThrow('boom');

    // Assert
    const marks = runAgent.mock.calls.map(([, workspace]) => (workspace as { env: Record<string, string> }).env.RONIN_AGENT_RUN);
    expect(marks).toEqual([expect.stringMatching(new RegExp(`^${process.pid}:.+`)), expect.stringMatching(new RegExp(`^${process.pid}:.+`))]);
    expect(marks[0]).not.toBe(marks[1]);
    expect(killRunLeftovers.mock.calls.map(([mark]) => mark)).toEqual(marks);
  });

  it('hands claude -p the MCP config it gives', async () => {
    await runAgentTask(task({ type: 'prototype', issueNumber: 1 }, { checkout: { kind: 'dir', dir: '/tmp/w' }, mcpConfigFile: '/tmp/mcp.json' }));

    expect(runAgent.mock.calls[0][0]).toMatchObject({ mcpConfigFile: '/tmp/mcp.json' });
  });
});

describe('runAgentTask — an untrusted PR head', () => {
  const review = (prepared: Partial<PreparedTask> = {}) =>
    task(
      { type: 'external-review', prNumber: 305 },
      {
        branch: 'detached@abc123',
        checkout: { kind: 'untrusted-pr-head', prNumber: 305, sha: 'abc123' },
        agents: {
          path: '/tmp/worktrees/external-review-out/305-abc123.agents.json',
          definitions: { 'review-security': { description: 'Seguridad', prompt: 'p', tools: ['Read'] } },
        },
        ...prepared,
      },
    );

  it('checks the PR head out by SHA, never by branch name', async () => {
    await runAgentTask(review());

    expect(ensureExternalReviewWorktree).toHaveBeenCalledWith(305, 'abc123');
    expect(ensureWorktree).not.toHaveBeenCalled();
  });

  it('removes the worktree-local .claude/ and CLAUDE.md before the headless run', async () => {
    await runAgentTask(review());

    expect(rm).toHaveBeenCalledWith('/tmp/worktree/.claude', { recursive: true, force: true });
    expect(rm).toHaveBeenCalledWith('/tmp/worktree/CLAUDE.md', { recursive: true, force: true });
    const worktreeRms = rm.mock.invocationCallOrder.filter((_, i) => String(rm.mock.calls[i][0]).startsWith('/tmp/worktree/'));
    const lastRmOrder = Math.max(...worktreeRms);
    expect(lastRmOrder).toBeLessThan(runAgent.mock.invocationCallOrder[0]);
  });

  it("removes what a Codex agent loads by itself instead, when it's the repo's agent (#921)", async () => {
    // Arrange
    agentKind.as = { kind: 'codex', projectFiles: ['AGENTS.md', 'AGENTS.override.md', '.codex', '.agents'] };

    // Act
    await runAgentTask(review()).finally(() => (agentKind.as = undefined));

    // Assert
    const removed = rm.mock.calls.map((c) => String(c[0])).filter((p) => p.startsWith('/tmp/worktree/'));
    expect(removed).toEqual(['/tmp/worktree/AGENTS.md', '/tmp/worktree/AGENTS.override.md', '/tmp/worktree/.codex', '/tmp/worktree/.agents']);
  });

  it('writes the workers to the --agents file, and removes it after the run', async () => {
    await runAgentTask(review());

    const [path, json] = writeFile.mock.calls[0] as [string, string];
    expect(path).toBe('/tmp/worktrees/external-review-out/305-abc123.agents.json');
    expect(Object.keys(JSON.parse(json))).toEqual(['review-security']);
    expect(runAgent.mock.calls[0][0]).toMatchObject({ subagentsFile: path });
    expect(rm).toHaveBeenCalledWith(path, { force: true });
  });

  it('removes the worktree after a successful run', async () => {
    await runAgentTask(review());

    expect(removeExternalReviewWorktree).toHaveBeenCalledWith(305);
  });

  it('removes the worktree after a failed run, without masking the error', async () => {
    runAgent.mockRejectedValueOnce(new Error('boom'));

    await expect(runAgentTask(review())).rejects.toThrow('boom');

    expect(removeExternalReviewWorktree).toHaveBeenCalledWith(305);
  });

  it('does not fail the task when cleanup itself fails', async () => {
    removeExternalReviewWorktree.mockRejectedValueOnce(new Error('cleanup exploded'));

    await expect(runAgentTask(review())).resolves.toBe('');
  });

  it('removes nothing for any other checkout', async () => {
    await runAgentTask(task({ type: 'fix-review', issueNumber: 228, prNumber: 229 }));

    expect(removeExternalReviewWorktree).not.toHaveBeenCalled();
    expect(removeTrustedFixWorktree).not.toHaveBeenCalled();
    expect(rm).not.toHaveBeenCalled();
  });
});

describe("runAgentTask — a human's branch", () => {
  // Not a plain ensureWorktree checkout: this branch is a trusted human's
  // own, routinely checked out in the primary worktree at the same time
  // (reproduced live on PR #336) — a plain branch checkout would collide
  // with that, so this uses the detached ensureTrustedFixWorktree instead,
  // same fix class as the untrusted head's SHA-based checkout above.
  const fix = () => task({ type: 'fix-comments-external', prNumber: 599 }, { branch: 'feat/cambio-cliente-pedido-creado', checkout: { kind: 'pr-branch' } });

  it('checks out the detached trusted-fix worktree by branch name, never a plain or external-review one', async () => {
    await runAgentTask(fix());

    expect(ensureTrustedFixWorktree).toHaveBeenCalledWith('feat/cambio-cliente-pedido-creado');
    expect(ensureWorktree).not.toHaveBeenCalled();
    expect(ensureExternalReviewWorktree).not.toHaveBeenCalled();
  });

  it('does not strip .claude or CLAUDE.md from the worktree', async () => {
    await runAgentTask(fix());

    expect(rm).not.toHaveBeenCalled();
  });

  it('removes the trusted-fix worktree after a successful run', async () => {
    await runAgentTask(fix());

    expect(removeTrustedFixWorktree).toHaveBeenCalledWith('feat/cambio-cliente-pedido-creado');
  });

  it('removes the trusted-fix worktree after a failed run, without masking the error', async () => {
    runAgent.mockRejectedValueOnce(new Error('boom'));

    await expect(runAgentTask(fix())).rejects.toThrow('boom');

    expect(removeTrustedFixWorktree).toHaveBeenCalledWith('feat/cambio-cliente-pedido-creado');
  });

  it('does not fail the task when trusted-fix cleanup itself fails', async () => {
    removeTrustedFixWorktree.mockRejectedValueOnce(new Error('cleanup exploded'));

    await expect(runAgentTask(fix())).resolves.toBe('');
  });
});

describe('runAgentTask — agent-run metrics', () => {
  beforeEach(() => {
    resetTickMetrics();
  });

  it('records a run on success', async () => {
    await runAgentTask(task({ type: 'fix-review', issueNumber: 228, prNumber: 229 }));

    expect(getTickAgentMetrics().agentRuns).toBe(1);
  });

  it('still records a run when the headless call fails', async () => {
    runAgent.mockRejectedValueOnce(new Error('boom'));

    await expect(runAgentTask(task({ type: 'fix-review', issueNumber: 228, prNumber: 229 }))).rejects.toThrow('boom');

    expect(getTickAgentMetrics().agentRuns).toBe(1);
  });

  it('records a run for a task with no issueNumber field', async () => {
    await runAgentTask(task({ type: 'external-review', prNumber: 305 }, { checkout: { kind: 'untrusted-pr-head', prNumber: 305, sha: 'abc123' } }));

    expect(getTickAgentMetrics().agentRuns).toBe(1);
  });
});

describe('runAgentTask — model and effort per task type', () => {
  it("runs each task on its own type's model and effort", async () => {
    await runAgentTask(task({ type: 'fix-review', issueNumber: 1, prNumber: 2 }));
    expect(runAgent.mock.calls[0][0]).toMatchObject({
      model: 'model-for-fix-review',
      effort: 'effort-for-fix-review',
      pluginDir: expect.stringMatching(/\/plugin$/),
    });
  });

  // Every task's behavior is its skill (#257): a run with neither actions
  // nor a seal loads the plugin too.
  it("loads ronin's skills in every run", async () => {
    await runAgentTask(task({ type: 'fix-review', issueNumber: 1, prNumber: 2 }));
    expect(runAgent.mock.calls[0][0].pluginDir).toMatch(/\/plugin$/);
  });
});

describe('runAgentTask — names', () => {
  it('names the run after its issue, then its PR, unless the task gives a label and a tag', async () => {
    await runAgentTask(task({ type: 'review-request', issueNumber: 228, prNumber: 229 }));
    await runAgentTask(task({ type: 'external-review', prNumber: 305 }));
    await runAgentTask(task({ type: 'portal-request', requestNumber: 31 }, { label: 'pedido P-31', tag: 'P-31' }));

    expect(runAgent.mock.calls.map(([run]) => run.label)).toEqual(['review-request #228', 'external-review #305', 'portal-request #P-31']);
  });
});

describe('runAgentTask — run record', () => {
  // The record of the last run, by the id runAgentTask gave it.
  async function lastRecord(): Promise<any[]> {
    const { readFileSync, readdirSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { logsDir } = await import('./run-files.js');
    const runs = join(logsDir(), 'runs');
    const file = readdirSync(runs, { recursive: true, encoding: 'utf8' }).find((f) => f.endsWith(`${runAgent.mock.calls.at(-1)![0].runId}.jsonl`))!;
    return readFileSync(join(runs, file), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
  }
  const slice = () => task({ type: 'implement-slice', issueNumber: 228, sliceIndex: 0, sliceTitle: 'Add foo' });

  it('records the run, hands it to runAgent, and closes it as ok', async () => {
    await runAgentTask(slice());

    const lines = await lastRecord();
    expect(lines[0]).toMatchObject({
      type: 'run_start',
      repo: 'contoso/contoso',
      taskType: 'implement-slice',
      label: 'issue #228',
      issueNumber: 228,
      sliceIndex: 0,
      sliceTitle: 'Add foo',
      model: 'model-for-implement-slice',
      worktree: '/tmp/worktree',
    });
    expect(lines.at(-1)).toMatchObject({ type: 'run_end', outcome: 'ok' });
    expect(runAgent.mock.calls[0][0]).toHaveProperty('runId', lines[0].runId);
  });

  it('names the portal request it belongs to', async () => {
    await runAgentTask(task({ type: 'portal-request', requestNumber: 31 }, { label: 'pedido P-31' }));

    expect((await lastRecord())[0]).toMatchObject({ label: 'pedido P-31', portalRequest: 31 });
  });

  it('records the group it is a step of, only inside one', async () => {
    const { withRunGroup } = await import('./run-group.js');
    await withRunGroup('preview:849:t', () => runAgentTask(task({ type: 'preview-seed-catalog', prNumber: 849 })));
    expect((await lastRecord())[0]).toMatchObject({ taskType: 'preview-seed-catalog', group: 'preview:849:t' });
    await runAgentTask(slice());
    expect((await lastRecord())[0]).not.toHaveProperty('group');
  });

  it('closes it with the kind of failure', async () => {
    const { AgentTimeoutError, AgentQuotaError } = await import('./errors.js');
    for (const [error, outcome] of [
      [new AgentTimeoutError('t'), 'timeout'],
      [new AgentQuotaError('u'), 'usage_limit'],
      [new Error('boom'), 'error'],
    ] as const) {
      runAgent.mockRejectedValueOnce(error);
      await expect(runAgentTask(slice())).rejects.toBe(error);
      expect((await lastRecord()).at(-1)).toMatchObject({ type: 'run_end', outcome });
    }
  });

  it('closes one a person cancelled as cancelled, whatever its agent said, with what it left (#1192)', async () => {
    const { AgentCancelledError } = await import('./errors.js');
    cancel.by = 'ana-dev';
    runAgent.mockRejectedValueOnce(new Error('claude was cancelled'));

    const run = runAgentTask(slice()).finally(() => (cancel.by = null));

    await expect(run).rejects.toBeInstanceOf(AgentCancelledError);
    expect((await lastRecord()).at(-1)).toMatchObject({ type: 'run_end', outcome: 'cancelled', error: 'La canceló ana-dev. Quedó sin subir: 1 commit.' });
  });
});

// #508: nothing starts while the repo's account is out of quota.
describe('runAgentTask without quota', () => {
  it('prepares nothing and runs nothing, and throws the gated error with its reset', async () => {
    const { mkdtempSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { recordUsageLimitHit } = await import('../claude/claude-usage.js');
    const { AgentQuotaError } = await import('./errors.js');
    const logs = process.env.RONIN_LOGS_DIR;
    process.env.RONIN_LOGS_DIR = mkdtempSync(join(tmpdir(), 'ronin-gated-'));
    const resetAt = new Date(Date.now() + 3_600_000).toISOString();
    // The quota registry, in the database.
    getDb.mockImplementation(() => testDb());
    await recordUsageLimitHit('', { resetAt });
    const prepare = vi.fn();

    try {
      const error = await runAgentTask({ type: 'implement-slice', issueNumber: 228, prepare }).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(AgentQuotaError);
      expect(error).toMatchObject({ gated: true, resetAt });
      expect(prepare).not.toHaveBeenCalled();
      expect(runAgent).not.toHaveBeenCalled();
    } finally {
      process.env.RONIN_LOGS_DIR = logs;
      getDb.mockImplementation(noDb);
    }
  });
});

describe('runOn', () => {
  function agentEnding(run: () => Promise<AgentResult>): AgentIntegration {
    return {
      connectionId: 'c',
      kind: 'claude',
      projectFiles: [],
      actor: actorOf('service_account'),
      capabilities: { sealed: true, actions: true, plugins: true, subagents: true },
      run,
      quota: async () => null,
      models: async () => [],
      live: () => {
        throw new Error('sin agente en vivo');
      },
      sessionKept: async () => false,
    };
  }
  const ended = (status: AgentResult['status'], error?: string): AgentResult => ({
    status,
    output: 'salida',
    ...(error ? { error } : {}),
    transcriptRef: null,
    durationMs: 1,
  });
  const go = (agent: AgentIntegration) => runOn(agent, { runId: 'r1', prompt: 'p', label: 'fix-review #2' }, { path: '/tmp/wt' });

  it("answers with the run's output when it went well", async () => {
    const output = await go(agentEnding(async () => ended('succeeded')));

    expect(output).toBe('salida');
  });

  it('turns a run past its time into a timeout, and a failed one into an error with why', async () => {
    const late = go(agentEnding(async () => ended('timed_out', 'se pasó de 30 minutos')));
    const failed = go(agentEnding(async () => ended('failed', 'claude exited with code 1')));

    await expect(late).rejects.toBeInstanceOf(AgentTimeoutError);
    await expect(failed).rejects.toThrow('claude exited with code 1');
  });

  it('turns an agent out of quota into the quota wait its callers know, with the reset', async () => {
    const resetAt = new Date('2099-01-01T05:00:00Z');

    const run = go(
      agentEnding(async () => {
        throw new IntegrationError('quota_exhausted', 'la cuenta de Claude northwind se quedó sin cuota', { resetAt });
      }),
    );

    await expect(run).rejects.toBeInstanceOf(AgentQuotaError);
    await expect(run).rejects.toMatchObject({ resetAt: resetAt.toISOString() });
  });

  it('turns an account that lost its login into the same wait, marked as the login, until it tries again (#921)', async () => {
    const resetAt = new Date('2099-01-01T05:30:00Z');

    const run = go(
      agentEnding(async () => {
        throw new IntegrationError('unauthorized', 'la cuenta de Codex equipo no tiene sesión', { resetAt });
      }),
    );

    await expect(run).rejects.toBeInstanceOf(AgentQuotaError);
    await expect(run).rejects.toMatchObject({ reason: 'login', estimated: true, resetAt: resetAt.toISOString() });
  });

  it('lets any other error of the agent through as it is', async () => {
    const unauthorized = new IntegrationError('unauthorized', 'la cuenta no tiene token');

    const run = go(
      agentEnding(async () => {
        throw unauthorized;
      }),
    );

    await expect(run).rejects.toBe(unauthorized);
  });
});
