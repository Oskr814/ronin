import { beforeEach, describe, expect, it } from 'vitest';
import type { AgentCapabilities, AgentIntegration, AgentTask, AgentWorkspace } from '../contract/agent.js';
import { expectActorConsistent, expectIntegrationError } from './common.js';

// The agent role's contract battery (#501, §10).

export interface AgentWorld {
  // The quota runs out; returns when it comes back.
  exhaustQuota(): Promise<Date>;
}

export interface AgentHarness {
  integration: AgentIntegration;
  world: AgentWorld;
  workspace: AgentWorkspace;
  // A task the agent finishes: for a real one, the recorded run's.
  task(): AgentTask;
}

export function describeAgentContract(name: string, makeHarness: () => Promise<AgentHarness>): void {
  describe(`contrato de agente: ${name}`, () => {
    let h: AgentHarness;
    let agent: AgentIntegration;

    beforeEach(async () => {
      h = await makeHarness();
      agent = h.integration;
    });

    it('expone su actor, y distinctActor sale de su perfil', () => {
      expectActorConsistent(agent);
    });

    it('corre una tarea y dice cómo le fue', async () => {
      const task = h.task();

      const result = await agent.run(task, h.workspace);

      expect(['succeeded', 'failed', 'timed_out']).toContain(result.status);
      expect(typeof result.output).toBe('string');
      expect(result.durationMs).toBeGreaterThanOrEqual(0);
      expect(result.costUsd === null || result.costUsd >= 0).toBe(true);
    });

    it('no corre lo que pide una capacidad que no tiene', async (ctx) => {
      const missing = (Object.keys(agent.capabilities) as (keyof AgentCapabilities)[]).filter((cap) => !agent.capabilities[cap]);
      if (missing.length === 0) return ctx.skip();

      const task = { ...h.task(), needs: { [missing[0]]: true } };

      await expectIntegrationError(agent.run(task, h.workspace), 'unsupported');
    });

    it('sin cuota, no corre: dice quota_exhausted con cuándo vuelve, y no se reintenta', async () => {
      const resetAt = await h.world.exhaustQuota();

      const error = await expectIntegrationError(agent.run(h.task(), h.workspace), 'quota_exhausted');

      expect(error.resetAt?.getTime()).toBe(resetAt.getTime());
      expect(error.retryable).toBe(false);
    });

    it('su cuota dice que se acabó, si sabe decir algo', async (ctx) => {
      const resetAt = await h.world.exhaustQuota();

      const quota = await agent.quota();
      if (quota === null) return ctx.skip();

      expect(quota.exhausted).toBe(true);
      expect(quota.resetAt?.getTime()).toBe(resetAt.getTime());
    });
  });
}
