import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useTestDb } from '@platform/db/use-test-db.js';

// What Delegar a ronin offers to run a work with (#1137): each agent of the
// repo's workspace at each level, and its account's other models.
const db = useTestDb(['agent_models', 'agent_levels']);

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
vi.mock('@platform/workers/worker-launch.js', () => ({ launchWorker: () => undefined }));

const { seedWorkspace } = await import('@domains/workspaces/testing.js');
const { setAgentLevel } = await import('../model-levels.js');
const { chooseAgentModels, recordAgentModels } = await import('@platform/agents/agent-models.js');
const { checkRunChoice, runChoicesOf } = await import('../run-choices.js');

const REPO = 'northwind/shoppingcart';
const NOW = new Date('2026-12-21T10:00:00Z');

let seeded = false;
beforeEach(async () => {
  if (!seeded) await seedWorkspace(db(), [{ productRepo: REPO, productRepoPath: '/sc', claudeConfigDir: '/home/x/.claude-northwind' }]);
  seeded = true;
  // Without the levels a Claude account gets when it joins (claude-levels.ts): each test maps its own.
  await db().deleteFrom('agent_levels').execute();
  await recordAgentModels(
    'claude',
    'northwind',
    {
      models: [
        { value: 'opus', name: 'Opus', efforts: ['high'] },
        { value: 'sonnet', name: 'Sonnet', default: true, efforts: ['medium'] },
        { value: 'claude-opus-8', name: 'Opus 8', older: true, efforts: [] },
      ],
    },
    NOW,
  );
  await setAgentLevel('jefa', 'claude', 'northwind', { level: 'balanced', model: 'sonnet', effort: 'medium' });
  await setAgentLevel('jefa', 'claude', 'northwind', { level: 'advanced', model: 'opus', effort: 'high' });
});

describe('what a work can be delegated with', () => {
  it("offers each agent's levels, Ultra as Avanzado, and the models outside them", async () => {
    // Act
    const choices = await runChoicesOf(REPO);

    // Assert
    expect(choices.level).toBe('balanced');
    expect(choices.agents).toEqual([
      expect.objectContaining({
        integration: 'claude',
        account: 'northwind',
        levels: {
          fast: null,
          balanced: { model: 'sonnet', effort: 'medium' },
          advanced: { model: 'opus', effort: 'high' },
          ultra: { model: 'opus', effort: 'high' },
        },
        others: [{ value: 'claude-opus-8', name: 'Opus 8' }],
      }),
    ]);
  });

  it("offers only the models used of a gateway's (#1353)", async () => {
    // Arrange
    await chooseAgentModels('claude', 'northwind', { chosen: ['opus', 'sonnet'], seen: ['opus', 'sonnet', 'claude-opus-8'] });

    // Act
    const { agents } = await runChoicesOf(REPO);
    const removed = await checkRunChoice(REPO, { agent: agents[0]!.id, model: 'claude-opus-8' });

    // Assert
    await db().deleteFrom('agent_models').execute();
    expect(agents[0]!.others).toEqual([]);
    expect(removed).toBeNull();
  });

  it('takes only what it offers', async () => {
    // Arrange
    const [agent] = (await runChoicesOf(REPO)).agents;

    // Act
    const checked = await Promise.all([
      checkRunChoice(REPO, { agent: agent.id, level: 'ultra' }),
      checkRunChoice(REPO, { agent: agent.id, model: 'claude-opus-8' }),
      checkRunChoice(REPO, { agent: agent.id, model: 'gpt-9' }),
      checkRunChoice(REPO, { agent: agent.id, level: 'maximo' }),
      checkRunChoice(REPO, { agent: '999999', level: 'fast' }),
    ]);

    // Assert
    expect(checked).toEqual([{ agent: agent.id, level: 'ultra' }, { agent: agent.id, model: 'claude-opus-8' }, null, null, null]);
  });
});
