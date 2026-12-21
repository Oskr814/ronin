import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentQuotaError } from './errors.js';

const account = vi.fn();
const models = vi.fn();
const chosen = vi.fn();
vi.mock('./repo-agent.js', () => ({ repoAccount: () => account() }));
vi.mock('./agent-models.js', () => ({ agentModelsOf: (...args: unknown[]) => models(...args) }));
vi.mock('./repo-context.js', () => ({ currentRepo: () => chosen() }));
vi.mock('../config/config.js', () => ({
  agentModelFor: () => 'large',
  agentEffortFor: () => 'high',
  levelFor: () => 'advanced',
}));

const { runModelFor, staleModelWait } = await import('./run-model.js');

const listed = (...values: string[]) => ({ measuredAt: '2026-12-21T00:00:00.000Z', models: values.map((value, i) => ({ value, default: i === 0 })) });

beforeEach(() => {
  account.mockReturnValue({ kind: 'codex', account: 'personal' });
  chosen.mockReturnValue(null);
  models.mockResolvedValue(listed('gpt-mini', 'gpt-grande'));
});

// #1137: what each run goes with, as its record says it.
describe('the model of a run', () => {
  it('names the model Codex runs a size with, its default when it has none, with the effort and level', async () => {
    models.mockResolvedValue(listed('gpt-grande', 'gpt-mini'));

    const run = await runModelFor('implement-slice');

    expect(run).toEqual({ asked: 'large', model: 'gpt-grande', effort: 'high', level: 'advanced' });
  });

  it("names Claude's alias, and no level for a model chosen outside them", async () => {
    account.mockReturnValue({ kind: 'claude', account: 'default' });
    chosen.mockReturnValue({ agent: { model: 'large' } });

    const run = await runModelFor('implement-slice');

    expect(run).toEqual({ asked: 'large', model: 'opus', effort: 'high', level: null });
  });
});

describe('a model the account no longer has', () => {
  it('waits for another model, on the model, not on the quota', async () => {
    models.mockResolvedValue(listed('gpt-mini'));

    const wait = await staleModelWait({ asked: 'gpt-grande', model: 'gpt-grande', effort: 'high', level: 'advanced' }, new Date('2026-12-21T10:00:00Z'));

    expect(wait).toBeInstanceOf(AgentQuotaError);
    expect(wait?.message).toBe('gpt-grande ya no está en la cuenta de Codex personal: las tareas de nivel Avanzado esperan a que se elija otro modelo.');
    expect([wait?.reason, wait?.resource, wait?.gated, wait?.resetAt]).toEqual(['model', 'model:codex:personal:gpt-grande', true, '2026-12-21T11:00:00.000Z']);
  });

  it('lets it through while the account has it, the list was never read, or the agent picks its default', async () => {
    const run = { asked: 'gpt-grande', model: 'gpt-grande', effort: 'high', level: 'advanced' as const };

    const there = await staleModelWait(run);
    models.mockResolvedValueOnce({ measuredAt: null, models: [] });
    const unread = await staleModelWait(run);
    const byDefault = await staleModelWait({ ...run, model: '' });

    expect([there, unread, byDefault]).toEqual([null, null, null]);
  });
});
