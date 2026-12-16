import { describe, it, expect, afterEach } from 'vitest';

for (const name of ['RONIN_GITHUB_TOKEN', 'RONIN_GITHUB_LOGIN', 'GMAIL_USER', 'GMAIL_APP_PASSWORD', 'NOTIFY_TO', 'RUNNER_ID']) {
  process.env[name] ??= 'x';
}
// .env doesn't choose models (#840): one there changes nothing.
process.env.AGENT_MODEL = 'haiku';
process.env.AGENT_EFFORT = 'low';

const { agentModelFor, agentEffortFor, defaultAgentModel, reviewWorkerModel, config } = await import('./config.js');
const { withActiveRepo } = await import('../agents/repo-context.js');

const limitedAccount = {
  productRepo: 'Contoso/contoso',
  productRepoPath: '/tmp/contoso',
  agent: { model: 'sonnet', effort: 'medium', models: { 'external-review': 'opus' }, efforts: { 'fix-review': 'high' }, reviewWorkerModel: 'haiku' },
};

afterEach(() => {
  delete process.env.AGENT_MODEL_FIX_REVIEW;
  (config as unknown as { taskOverrides: unknown }).taskOverrides = {};
});

describe('agentModelFor / agentEffortFor', () => {
  it('runs preview-data-delta on the small size and a deep task on the global default; a fast one with little effort (#739, #1048)', () => {
    expect(agentModelFor('preview-data-delta')).toBe('small');
    expect(agentModelFor('external-review')).toBe('large');
    expect(agentEffortFor('preview-data-delta')).toBe('low');
    expect(agentEffortFor('prepare-preview-data')).toBe('medium');
    expect(agentEffortFor('external-review')).toBe('high');
    expect(agentModelFor('write-update')).toBe('large');
  });

  it('runs a task on its workspace’s choice for its level, over the code’s defaults (#739)', async () => {
    const repo = {
      productRepo: 'Contoso/contoso',
      productRepoPath: '/tmp/contoso',
      agent: { model: 'sonnet', tiers: { fast: { model: 'opus', effort: 'medium' }, normal: { model: 'haiku' } } },
    };

    await withActiveRepo(repo, async () => {
      expect(agentModelFor('preview-data-delta')).toBe('opus');
      expect(agentEffortFor('preview-data-delta')).toBe('medium');
      expect(agentModelFor('prepare-preview-data')).toBe('haiku');
      expect(agentEffortFor('prepare-preview-data')).toBe('medium');
      expect(agentModelFor('implement-slice')).toBe('sonnet');
    });
  });

  it("lets a task type's own choice in Ajustes override it, and not AGENT_MODEL_<TASK_TYPE> (#840)", () => {
    process.env.AGENT_MODEL_FIX_REVIEW = 'haiku';
    (config as unknown as { taskOverrides: unknown }).taskOverrides = { 'preview-data-delta': { model: 'sonnet', effort: 'medium' } };

    expect(agentModelFor('fix-review')).toBe('large');
    expect(agentModelFor('preview-data-delta')).toBe('sonnet');
    expect(agentEffortFor('preview-data-delta')).toBe('medium');
  });
});

describe('a workspace on Codex (#1019)', () => {
  it("runs on its level's Codex model, not a task type's Claude choice, which Codex doesn't take", async () => {
    // Arrange
    (config as unknown as { taskOverrides: unknown }).taskOverrides = {
      'preview-data-delta': { model: 'sonnet', effort: 'max' },
      'prepare-preview-data': { model: 'gpt-8-sol', effort: 'low' },
    };
    const repo = {
      productRepo: 'Contoso/contoso',
      productRepoPath: '/tmp/contoso',
      codex: { account: 'equipo', home: '' },
      agent: { model: 'gpt-9-luna', tiers: { fast: { model: 'gpt-8-sol', effort: 'medium' } } },
    };

    // Act
    const chosen = await withActiveRepo(repo, async () => ({
      fast: [agentModelFor('preview-data-delta'), agentEffortFor('preview-data-delta')],
      own: [agentModelFor('prepare-preview-data'), agentEffortFor('prepare-preview-data')],
      deep: agentModelFor('implement-slice'),
    }));

    // Assert
    expect(chosen).toEqual({ fast: ['gpt-8-sol', 'medium'], own: ['gpt-8-sol', 'low'], deep: 'gpt-9-luna' });
  });

  it('without levels chosen, runs fast and normal tasks on the medium size, which Codex turns into the small model (#1048)', async () => {
    // Arrange
    (config as unknown as { taskOverrides: unknown }).taskOverrides = {};
    const codex = { productRepo: 'Contoso/contoso', productRepoPath: '/tmp/contoso', codex: { account: 'equipo', home: '' }, agent: { model: 'gpt-9-luna' } };
    const claude = { productRepo: 'Contoso/contoso', productRepoPath: '/tmp/contoso', agent: { model: 'opus' } };

    // Act
    const run = () => ({ fast: agentModelFor('live-edit'), normal: agentModelFor('write-update'), deep: agentModelFor('implement-slice') });
    const onCodex = await withActiveRepo(codex, async () => run());
    const onClaude = await withActiveRepo(claude, async () => run());

    // Assert
    expect(onCodex).toEqual({ fast: 'medium', normal: 'medium', deep: 'gpt-9-luna' });
    expect(onClaude).toEqual({ fast: 'medium', normal: 'opus', deep: 'opus' });
  });
});

describe('per-account defaults (repos.json agent block)', () => {
  it("replaces the global default with the repo's own, but keeps the per-task defaults", async () => {
    await withActiveRepo(limitedAccount, async () => {
      expect(defaultAgentModel()).toBe('sonnet');
      expect(agentModelFor('fix-review')).toBe('sonnet');
      expect(agentModelFor('preview-data-delta')).toBe('small');
      expect(agentEffortFor('fix-e2e')).toBe('medium');
      expect(reviewWorkerModel()).toBe('haiku');
    });
  });

  it("lets the repo's per-task value win over everything", async () => {
    await withActiveRepo(limitedAccount, async () => {
      expect(agentModelFor('external-review')).toBe('opus');
      expect(agentEffortFor('fix-review')).toBe('high');
    });
  });

  it('leaves the global defaults for a repo without an agent block, and outside any repo', async () => {
    await withActiveRepo({ productRepo: 'a/b', productRepoPath: '/tmp/a' }, async () => {
      expect(agentModelFor('fix-review')).toBe('large');
      expect(reviewWorkerModel()).toBe('medium');
    });
    expect(agentModelFor('fix-review')).toBe('large');
  });
});
