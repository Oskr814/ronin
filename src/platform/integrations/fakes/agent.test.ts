import { describe, expect, it } from 'vitest';
import { describeAgentContract, type AgentHarness } from '../contract-tests/agent.js';
import { FakeClock } from './common.js';
import { FakeAgent, type FakeAgentOptions } from './agent.js';

// The agent contract against the fake: a subscription, an API key without
// a quota to report, and an agent without ronin's plugin or sealing.

const workspace = { path: '/work/northwind-tienda' };

function harness(opts: FakeAgentOptions = {}): () => Promise<AgentHarness> {
  return async () => {
    const fake = new FakeAgent(opts);
    let runs = 0;

    return {
      integration: fake,
      workspace,
      task: () => ({ runId: `run-${++runs}`, prompt: 'Implementá la tarea 1' }),
      world: { exhaustQuota: async () => fake.world.exhaustQuota() },
    };
  };
}

describeAgentContract('falsa, con suscripción', harness({ actor: { profile: 'personal', identity: { id: 'u-ana' } } }));
describeAgentContract('falsa, con API key', harness({ reportsQuota: false }));
describeAgentContract('falsa, sin plugin ni sellado', harness({ capabilities: { plugins: false, sealed: false } }));

describe('FakeAgent', () => {
  it('responde lo que se le guionó, en orden, y avanza el reloj', async () => {
    const clock = new FakeClock('2026-03-01T09:00:00Z');
    const agent = new FakeAgent({ clock });
    agent.world.script({ status: 'failed', output: 'no compila', durationMs: 30_000 }, (task) => ({ output: `hecho: ${task.runId}` }));

    const first = await agent.run({ runId: 'r1', prompt: 'a' }, workspace);
    const second = await agent.run({ runId: 'r2', prompt: 'b' }, workspace);

    expect(first).toMatchObject({ status: 'failed', output: 'no compila', durationMs: 30_000 });
    expect(second).toMatchObject({ status: 'succeeded', output: 'hecho: r2' });
    expect(clock.now().toISOString()).toBe('2026-03-01T09:00:31.000Z');
    expect(agent.world.runs().map((r) => r.task.runId)).toEqual(['r1', 'r2']);
  });

  it('la cuota vuelve cuando llega su reinicio', async () => {
    const clock = new FakeClock();
    const agent = new FakeAgent({ clock });
    agent.world.exhaustQuota(new Date(clock.now().getTime() + 3600_000));
    clock.advance(3600_000);

    const result = await agent.run({ runId: 'r1', prompt: 'a' }, workspace);

    expect(result.status).toBe('succeeded');
    expect(await agent.quota()).toEqual({ exhausted: false, used: 0, resetAt: null });
  });
});
