import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentTask, AgentWorkspace } from '../integrations/contract/agent.js';

// A call aside from any run (#994): the account a run would use, and its user.

const users = vi.hoisted(() => ({ lease: null as null | { name: string; uid: number; gid: number; home: string }, released: [] as unknown[] }));
vi.mock('./agent-user.js', () => ({
  leaseAgentUser: async () => users.lease,
  releaseAgentUser: async (lease: unknown) => void users.released.push(lease),
}));

const runAgent = vi.fn<(task: AgentTask, workspace: AgentWorkspace) => Promise<string>>();
vi.mock('./repo-agent.js', async () => {
  const { agentOf } = await import('./testing.js');
  return { repoAgent: () => agentOf((task, workspace) => runAgent(task, workspace)) };
});

const { askAside } = await import('./aside.js');

const task = { label: 'commit', prompt: 'el asunto', model: 'haiku', tools: 'none' as const };

beforeEach(() => {
  users.lease = null;
  users.released = [];
  runAgent.mockReset();
  runAgent.mockResolvedValue('exploración: agregar algo');
});

describe('askAside', () => {
  it("goes as an agent's user, with its HOME and in its home, and gives the user back", async () => {
    users.lease = { name: 'agent-4', uid: 6504, gid: 11700, home: '/home/agent-4' };

    const answer = await askAside(task, '/repos/x/ronin-worktrees/exploration-1');

    expect(answer).toBe('exploración: agregar algo');
    const [asked, workspace] = runAgent.mock.calls[0];
    expect(asked).toMatchObject({ prompt: 'el asunto', model: 'haiku', tools: 'none', aside: true });
    expect(workspace).toEqual({ path: '/home/agent-4', env: { HOME: '/home/agent-4' }, runAs: users.lease });
    expect(users.released).toEqual([users.lease]);
  });

  it('goes as ronin, in the checkout, without agent users', async () => {
    const answer = await askAside(task, '/repos/x/ronin-worktrees/exploration-1');

    expect(answer).toBe('exploración: agregar algo');
    expect(runAgent.mock.calls[0][1]).toEqual({ path: '/repos/x/ronin-worktrees/exploration-1' });
  });

  it('gives the user back when the call fails', async () => {
    users.lease = { name: 'agent-4', uid: 6504, gid: 11700, home: '/home/agent-4' };
    runAgent.mockRejectedValue(new Error('no respondió'));

    const asking = askAside(task, '/repos/x');

    await expect(asking).rejects.toThrow('no respondió');
    expect(users.released).toEqual([users.lease]);
  });
});
