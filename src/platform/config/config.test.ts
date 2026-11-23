import { describe, it, expect, afterEach } from 'vitest';

for (const name of ['RONIN_GITHUB_TOKEN', 'RONIN_GITHUB_LOGIN', 'GMAIL_USER', 'GMAIL_APP_PASSWORD', 'NOTIFY_TO', 'RUNNER_ID']) {
  process.env[name] ??= 'x';
}
delete process.env.AGENT_MODEL;
delete process.env.AGENT_EFFORT;

const { agentModelFor, agentEffortFor, defaultAgentModel, reviewWorkerModel } = await import('./config.js');
const { withActiveRepo } = await import('../agents/repo-context.js');

const limitedAccount = {
  productRepo: 'Contoso/contoso',
  productRepoPath: '/tmp/contoso',
  agent: { model: 'sonnet', effort: 'medium', models: { 'external-review': 'opus' }, efforts: { 'fix-review': 'high' }, reviewWorkerModel: 'haiku' },
};

afterEach(() => {
  delete process.env.AGENT_MODEL_FIX_REVIEW;
  delete process.env.AGENT_MODEL_PREVIEW_DATA_DELTA;
  delete process.env.AGENT_EFFORT_PREVIEW_DATA_DELTA;
});

describe('agentModelFor / agentEffortFor', () => {
  it('runs preview-data-delta on haiku and a deep task on the global default; a fast one with little effort (#739)', () => {
    expect(agentModelFor('preview-data-delta')).toBe('haiku');
    expect(agentModelFor('external-review')).toBe('opus');
    expect(agentEffortFor('preview-data-delta')).toBe('low');
    expect(agentEffortFor('prepare-preview-data')).toBe('medium');
    expect(agentEffortFor('external-review')).toBe('high');
    expect(agentModelFor('write-update')).toBe('opus');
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

  it('lets AGENT_MODEL_<TASK_TYPE> / AGENT_EFFORT_<TASK_TYPE> override one task type', () => {
    process.env.AGENT_MODEL_FIX_REVIEW = 'sonnet';
    process.env.AGENT_MODEL_PREVIEW_DATA_DELTA = 'sonnet';
    process.env.AGENT_EFFORT_PREVIEW_DATA_DELTA = 'low';
    expect(agentModelFor('fix-review')).toBe('sonnet');
    expect(agentModelFor('preview-data-delta')).toBe('sonnet');
    expect(agentEffortFor('preview-data-delta')).toBe('low');
    expect(agentModelFor('fix-e2e')).toBe('opus');
  });

  it('treats an empty override as "use the Claude config", like the global ones', () => {
    process.env.AGENT_MODEL_PREVIEW_DATA_DELTA = '';
    expect(agentModelFor('preview-data-delta')).toBe('');
  });
});

describe('per-account defaults (repos.json agent block)', () => {
  it("replaces the global default with the repo's own, but keeps the per-task defaults", async () => {
    await withActiveRepo(limitedAccount, async () => {
      expect(defaultAgentModel()).toBe('sonnet');
      expect(agentModelFor('fix-review')).toBe('sonnet');
      expect(agentModelFor('preview-data-delta')).toBe('haiku');
      expect(agentEffortFor('fix-e2e')).toBe('medium');
      expect(reviewWorkerModel()).toBe('haiku');
    });
  });

  it("lets the repo's per-task value win over everything, AGENT_MODEL_<TASK_TYPE> included", async () => {
    process.env.AGENT_MODEL_FIX_REVIEW = 'opus';
    await withActiveRepo(limitedAccount, async () => {
      expect(agentModelFor('external-review')).toBe('opus');
      expect(agentEffortFor('fix-review')).toBe('high');
      expect(agentModelFor('fix-review')).toBe('opus');
    });
  });

  it('leaves the global defaults for a repo without an agent block, and outside any repo', async () => {
    await withActiveRepo({ productRepo: 'a/b', productRepoPath: '/tmp/a' }, async () => {
      expect(agentModelFor('fix-review')).toBe('opus');
      expect(reviewWorkerModel()).toBe('sonnet');
    });
    expect(agentModelFor('fix-review')).toBe('opus');
  });
});
