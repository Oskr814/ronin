import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTestDb } from '@platform/db/use-test-db.js';

// The models of each agent account (#1019): asked in the runner, kept in
// the database, and what a model chosen in Ajustes is checked against.
const db = useTestDb(['agent_models', 'settings', 'settings_log']);

vi.mock('@platform/config/config.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('@platform/config/config.js')>();

  return { ...real, taskEnvModel: () => undefined, taskEnvEffort: () => undefined, taskDefaultModel: () => undefined, taskDefaultEffort: () => undefined };
});
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
const workers = vi.hoisted(() => ({ launched: [] as Array<[string, unknown]> }));
vi.mock('@platform/workers/worker-launch.js', () => ({
  launchWorker: (name: string, request: unknown) => {
    workers.launched.push([name, request]);
    return undefined;
  },
}));

const { seedWorkspace } = await import('@domains/workspaces/testing.js');
const { agentModelsView, askAgentModels, ASK_AGAIN_MS, MODELS_WORKER, readModelsOnce } = await import('../agent-models.js');
const { agentModelsOf, readAgentModels, recordAgentModels } = await import('@platform/agents/agent-models.js');
const { FakeAgent } = await import('@platform/integrations/fakes/agent.js');
const { IntegrationError } = await import('@platform/integrations/contract/errors.js');

const ENTRIES = [{ productRepo: 'northwind/shoppingcart', productRepoPath: '/sc', claudeConfigDir: '/home/x/.claude-northwind' }];
const NOW = new Date('2026-12-14T10:00:00Z');
const LIST = [
  { value: 'opus', name: 'Opus 9', default: true, efforts: ['low', 'high'] },
  { value: 'claude-opus-8', name: 'Opus 8', older: true, efforts: ['low'] },
];

beforeAll(() => seedWorkspace(db(), ENTRIES));

beforeEach(() => {
  workers.launched = [];
});

describe('askAgentModels', () => {
  it("asks the account's models in the runner, with its config directory, and says when", async () => {
    const out = await askAgentModels('jefa', 'claude', 'northwind', NOW);

    expect(out).toEqual({ askedAt: NOW.toISOString() });
    expect(workers.launched).toEqual([[MODELS_WORKER, { integration: 'claude', account: 'northwind', dir: '/home/x/.claude-northwind' }]]);
  });

  it("refuses an agent or an account ronin doesn't have, and asks nothing", async () => {
    const agent = await askAgentModels('jefa', 'gemini', 'northwind').catch((error: { status: number }) => error.status);
    const account = await askAgentModels('jefa', 'claude', 'nadie').catch((error: { status: number }) => error.status);

    expect(agent).toBe(404);
    expect(account).toBe(404);
    expect(workers.launched).toEqual([]);
  });
});

describe('readModelsOnce', () => {
  const request = (account: string) => ({ integration: 'codex' as const, account, dir: `/data/codex/${account}` });
  const at = (ms: number) => NOW.getTime() + ms;
  const answered = (account: string, ms: number, error: string | null) => ({
    integration: 'codex',
    account,
    models: [],
    measuredAt: null,
    triedAt: new Date(at(ms)).toISOString(),
    error,
    small: null,
    chosen: null,
    fresh: [],
  });

  it('asks an account once while it has no answer, and again a while later', () => {
    // Act
    const first = readModelsOnce(request('trabajo'), null, at(0));
    const again = readModelsOnce(request('trabajo'), null, at(60_000));
    const later = readModelsOnce(request('trabajo'), null, at(ASK_AGAIN_MS));

    // Assert
    expect([first, again, later]).toEqual([true, false, true]);
    expect(workers.launched).toEqual([
      [MODELS_WORKER, request('trabajo')],
      [MODELS_WORKER, request('trabajo')],
    ]);
  });

  it('after an error, waits a while from the answer, also in a process that never asked', () => {
    // Arrange
    const failed = answered('personal', 0, 'codex no respondió');

    // Act
    const soon = readModelsOnce(request('personal'), failed, at(ASK_AGAIN_MS - 1));
    const later = readModelsOnce(request('personal'), failed, at(ASK_AGAIN_MS));

    // Assert
    expect([soon, later]).toEqual([false, true]);
    expect(workers.launched).toEqual([[MODELS_WORKER, request('personal')]]);
  });

  it('asks each account on its own', () => {
    // Act
    readModelsOnce(request('uno'), null, at(0));
    readModelsOnce(request('dos'), null, at(0));

    // Assert
    expect(workers.launched.map(([, r]) => (r as { account: string }).account)).toEqual(['uno', 'dos']);
  });
});

describe('readAgentModels', () => {
  it('keeps what the agent said, with when', async () => {
    const agent = new FakeAgent();
    agent.world.setModels(LIST);

    await readAgentModels(agent, 'claude', 'northwind', () => NOW);

    expect(await agentModelsView()).toEqual({
      lists: [
        {
          integration: 'claude',
          account: 'northwind',
          models: LIST,
          measuredAt: NOW.toISOString(),
          triedAt: NOW.toISOString(),
          error: null,
          small: null,
          chosen: null,
          fresh: [],
        },
      ],
    });
  });

  it('a failure keeps the last list, and says why', async () => {
    await recordAgentModels('claude', 'northwind', { models: LIST }, NOW);
    const agent = new FakeAgent();
    agent.failures.failNext('models', new IntegrationError('unsupported', 'claude no respondió'));
    const later = new Date(NOW.getTime() + 60_000);

    await readAgentModels(agent, 'claude', 'northwind', () => later);

    expect(await agentModelsOf('claude', 'northwind')).toMatchObject({
      models: LIST,
      measuredAt: NOW.toISOString(),
      triedAt: later.toISOString(),
      error: 'claude no respondió',
    });
  });
});
