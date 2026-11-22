import type { AgentIntegration, AgentTask, AgentWorkspace } from '../integrations/contract/agent.js';
import { actorOf } from '../integrations/contract/common.js';

// For the tests of what runs an agent: an agent whose runs are `run`'s, to
// read what each task asked of it (repo-agent.ts's repoAgent, mocked). What
// `run` returns is the run's answer, and what it throws, the run's error.
export function agentOf(run: (task: AgentTask, workspace: AgentWorkspace) => Promise<string | undefined>): AgentIntegration {
  return {
    connectionId: 'claude:test',
    actor: actorOf('service_account'),
    capabilities: { sealed: true, actions: true, plugins: true },
    async run(task, workspace) {
      const output = await run(task, workspace);

      return { status: 'succeeded', output: output ?? '', transcriptRef: null, costUsd: null, durationMs: 0 };
    },
    async quota() {
      return null;
    },
  };
}
