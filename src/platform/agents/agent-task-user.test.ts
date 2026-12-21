import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AgentTask, PreparedTask } from './agent-task.js';
import { useTestDb } from '@platform/db/use-test-db.js';

// The quotas, the locks and the runs are in the database (#831).
useTestDb(['quotas', 'repo_state', 'locks', 'lock_waits', 'runs']);

// Which user a run goes as (agent-user.ts): one leased for the run alone,
// released when it ends, or the one of the checkout it runs in.

vi.mock('../config/config.js', () => ({
  config: { worktreeBaseRef: 'origin/main' },
  agentModelFor: () => undefined,
  agentEffortFor: () => undefined,
  levelFor: () => 'balanced',
}));
vi.mock('./repo-context.js', () => ({
  activeRepo: () => ({ productRepo: 'contoso/contoso', productRepoPath: '/tmp/repo', worktreeBasePath: '/tmp/worktrees' }),
  // No work delegated with its own model (#1137): runs read none.
  currentRepo: () => null,
  withActiveRepo: (_repo: unknown, fn: () => unknown) => fn(),
}));

const ensureAgentPrClone = vi.fn();
const removeAgentPrClone = vi.fn();
const ensureExternalReviewWorktree = vi.fn();
vi.mock('../git/worktree.js', () => ({
  ensureAgentPrClone: (...args: unknown[]) => ensureAgentPrClone(...args),
  removeAgentPrClone: (...args: unknown[]) => removeAgentPrClone(...args),
  ensureExternalReviewWorktree: (...args: unknown[]) => ensureExternalReviewWorktree(...args),
  removeExternalReviewWorktree: vi.fn(async () => {}),
}));

const runAgent = vi.fn();
vi.mock('./repo-agent.js', async (importOriginal) => {
  const { agentOf } = await import('./testing.js');
  return { ...(await importOriginal<typeof import('./repo-agent.js')>()), repoAgent: () => agentOf((task, workspace) => runAgent(task, workspace)) };
});
vi.mock('@platform/integrations/github/read-token.js', () => ({ mintReadToken: async () => null }));

const exec = vi.fn();
vi.mock('../host/host.js', () => ({
  host: () => ({
    exec: (...args: unknown[]) => exec(...args),
    fs: {
      mkdir: vi.fn(async () => {}),
      rm: vi.fn(async () => {}),
      rename: vi.fn(async () => {}),
      readdir: vi.fn(async () => []),
      writeFile: vi.fn(async () => {}),
    },
  }),
}));

const lease = { name: 'agent-3', uid: 6503, gid: 11700, home: '/home/agent-3', id: 'l3', slot: 3, purpose: 'external-review #305' };
const preview = {
  name: 'agent-9',
  uid: 6509,
  gid: 11700,
  home: '/home/agent-9',
  id: 'l9',
  slot: 9,
  purpose: 'preview PR #12',
  checkout: '/tmp/worktrees/preview-pr-12',
};
const leaseAgentUser = vi.fn();
const releaseAgentUser = vi.fn();
const checkoutLease = vi.fn();
vi.mock('./agent-user.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./agent-user.js')>()),
  leaseAgentUser: (...args: unknown[]) => leaseAgentUser(...args),
  releaseAgentUser: (...args: unknown[]) => releaseAgentUser(...args),
  checkoutLease: (...args: unknown[]) => checkoutLease(...args),
}));

const { runAgentTask } = await import('./agent-task.js');

function task(prepared: Partial<PreparedTask>): AgentTask {
  return { type: 'external-review', prNumber: 305, prepare: async () => ({ branch: 'pr-305', prompt: 'p', checkout: { kind: 'branch' }, ...prepared }) };
}

const review = task({ checkout: { kind: 'untrusted-pr-head', prNumber: 305, sha: 'abc123' }, sealed: { outputDir: '/tmp/out' } });

beforeEach(() => {
  vi.clearAllMocks();
  leaseAgentUser.mockResolvedValue(lease);
  releaseAgentUser.mockResolvedValue(undefined);
  checkoutLease.mockResolvedValue(null);
  ensureAgentPrClone.mockResolvedValue('/tmp/worktrees/agent-external-pr-305');
  removeAgentPrClone.mockResolvedValue(undefined);
  exec.mockResolvedValue({ stdout: '', stderr: '' });
  runAgent.mockResolvedValue('ok');
});

describe("runAgentTask — the run's user", () => {
  it('leases a user for the run, clones as it, and releases it once the clone is gone', async () => {
    await runAgentTask(review);

    expect(ensureAgentPrClone).toHaveBeenCalledWith(305, 'abc123', lease, undefined);
    expect(runAgent.mock.calls[0][1]).toMatchObject({ runAs: lease, env: { HOME: '/home/agent-3' } });
    expect(releaseAgentUser).toHaveBeenCalledWith(lease);
    expect(releaseAgentUser.mock.invocationCallOrder[0]).toBeGreaterThan(removeAgentPrClone.mock.invocationCallOrder[0]);
  });

  it('releases it when the run fails, and when its clone does', async () => {
    runAgent.mockRejectedValueOnce(new Error('boom'));
    await expect(runAgentTask(review)).rejects.toThrow('boom');
    ensureAgentPrClone.mockRejectedValueOnce(new Error('sin red'));

    await expect(runAgentTask(review)).rejects.toThrow('sin red');

    expect(releaseAgentUser.mock.calls).toEqual([[lease], [lease]]);
  });

  it('goes as the user of the checkout it runs in, and leaves it to the checkout', async () => {
    checkoutLease.mockResolvedValue(preview);

    await runAgentTask(task({ checkout: { kind: 'dir', dir: async () => preview.checkout }, sealed: { outputDir: '/tmp/out' } }));

    expect(checkoutLease).toHaveBeenCalledWith(preview.checkout);
    expect(leaseAgentUser).not.toHaveBeenCalled();
    expect(runAgent.mock.calls[0][1].path).toBe(preview.checkout);
    expect(runAgent.mock.calls[0][1].runAs).toBe(preview);
    expect(releaseAgentUser).toHaveBeenCalledWith(null);
  });

  it('runs as ronin, with no user, without agent users or when it neither has actions on a branch nor is sealed', async () => {
    leaseAgentUser.mockResolvedValue(null);
    ensureExternalReviewWorktree.mockResolvedValue('/tmp/worktrees/external-pr-305');

    await runAgentTask(review);
    await runAgentTask(task({ checkout: { kind: 'dir', dir: '/tmp/novedades' } }));

    expect(ensureExternalReviewWorktree).toHaveBeenCalledWith(305, 'abc123');
    expect(runAgent.mock.calls.every(([, workspace]) => workspace.runAs === undefined)).toBe(true);
    expect(leaseAgentUser).toHaveBeenCalledTimes(1);
    expect(checkoutLease).not.toHaveBeenCalled();
  });
});
