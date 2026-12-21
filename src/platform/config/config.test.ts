import { describe, it, expect } from 'vitest';

for (const name of ['RONIN_GITHUB_TOKEN', 'RONIN_GITHUB_LOGIN', 'GMAIL_USER', 'GMAIL_APP_PASSWORD', 'NOTIFY_TO', 'RUNNER_ID']) {
  process.env[name] ??= 'x';
}
// .env doesn't choose models (#840): one there changes nothing.
process.env.AGENT_MODEL = 'haiku';
process.env.AGENT_EFFORT = 'low';

const { agentModelFor, agentEffortFor, defaultAgentModel, levelFor, reviewWorkerModel } = await import('./config.js');
const { withActiveRepo } = await import('../agents/repo-context.js');

const levels = {
  fast: { model: 'haiku', effort: 'low' },
  balanced: { model: 'sonnet', effort: 'medium' },
  advanced: { model: 'opus', effort: 'high' },
};
const repo = (agent: Record<string, unknown>) => ({ productRepo: 'Contoso/contoso', productRepoPath: '/tmp/contoso', agent });

describe('agentModelFor / agentEffortFor (#1137)', () => {
  it("runs a task on its workspace's level, in its account's model for that level", async () => {
    // Arrange
    const entry = repo({ level: 'balanced', levels, tasks: {} });

    // Act
    const chosen = await withActiveRepo(entry, async () => [agentModelFor('implement-slice'), agentEffortFor('implement-slice')]);

    // Assert
    expect(chosen).toEqual(['sonnet', 'medium']);
  });

  it("runs ronin's own exceptions on their level, unless the workspace changed or took them away", async () => {
    // Arrange
    const entry = repo({ level: 'advanced', levels, tasks: { 'live-edit': null, 'pr-question': 'balanced', 'review-pr': 'fast' } });

    // Act
    const chosen = await withActiveRepo(entry, async () => ({
      ronin: levelFor('spec-prototype'),
      takenAway: levelFor('live-edit'),
      changed: levelFor('pr-question'),
      own: agentModelFor('review-pr'),
      rest: agentModelFor('implement-slice'),
    }));

    // Assert
    expect(chosen).toEqual({ ronin: 'fast', takenAway: 'advanced', changed: 'balanced', own: 'haiku', rest: 'opus' });
  });

  it("runs an unmapped ultra on advanced's model, and another unmapped level on ronin's size", async () => {
    // Arrange
    const ultra = repo({ level: 'ultra', levels, tasks: {} });
    const unmapped = repo({ level: 'balanced', levels: { advanced: levels.advanced }, tasks: {} });

    // Act
    const onUltra = await withActiveRepo(ultra, async () => [agentModelFor('plan'), agentEffortFor('plan')]);
    const onUnmapped = await withActiveRepo(unmapped, async () => [agentModelFor('plan'), agentEffortFor('plan')]);

    // Assert
    expect(onUltra).toEqual(['opus', 'high']);
    expect(onUnmapped).toEqual(['medium', 'medium']);
  });

  it('outside a workspace, runs on Equilibrado in ronin’s sizes, not on what .env says (#840)', async () => {
    // Act
    const outside = [agentModelFor('fix-review'), agentEffortFor('fix-review'), defaultAgentModel()];
    const bare = await withActiveRepo({ productRepo: 'a/b', productRepoPath: '/tmp/a' }, async () => [agentModelFor('fix-review'), reviewWorkerModel()]);

    // Assert
    expect(outside).toEqual(['medium', 'medium', 'medium']);
    expect(bare).toEqual(['medium', 'medium']);
  });

  it("keeps a repo's reviewers' model", async () => {
    // Act
    const model = await withActiveRepo(repo({ reviewWorkerModel: 'haiku' }), async () => reviewWorkerModel());

    // Assert
    expect(model).toBe('haiku');
  });
});
