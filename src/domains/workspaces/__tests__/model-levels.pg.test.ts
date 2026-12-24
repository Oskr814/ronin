import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useTestDb } from '@platform/db/use-test-db.js';

// Ajustes → Agente y modelos (#1137): each agent account maps ronin's levels
// to its models, and each workspace chooses its level and its exceptions.
const db = useTestDb(['agent_models', 'agent_levels', 'task_levels', 'settings_log']);

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
vi.mock('@platform/workers/worker-launch.js', () => ({ launchWorker: () => undefined }));

const { seedWorkspace } = await import('@domains/workspaces/testing.js');
const { modelsPageView, setAgentLevel, setTaskLevel, setWorkspaceLevel } = await import('../model-levels.js');
const { recordAgentModels } = await import('@platform/agents/agent-models.js');
const { useClaudeAgent, useCodexAgent } = await import('../connections.js');
const { loadRepos } = await import('@platform/config/repos.js');
const { readSettingsLog } = await import('../settings.js');

const ENTRIES = [{ productRepo: 'northwind/shoppingcart', productRepoPath: '/sc', claudeConfigDir: '/home/x/.claude-northwind' }];
const NOW = new Date('2026-12-21T10:00:00Z');
const CLAUDE = [
  { value: 'opus', name: 'Opus', efforts: ['low', 'medium', 'high'] },
  { value: 'sonnet', name: 'Sonnet', default: true, efforts: ['low', 'medium', 'high'] },
  { value: 'haiku', name: 'Haiku', efforts: [] },
];

let seeded = false;
beforeEach(async () => {
  if (!seeded) await seedWorkspace(db(), ENTRIES);
  seeded = true;
  // Without the levels a Claude account gets when it joins (claude-levels.ts): each test maps its own.
  await db().deleteFrom('agent_levels').execute();
  await db().updateTable('workspaces').set({ default_level: 'balanced' }).execute();
  await recordAgentModels('claude', 'northwind', { models: CLAUDE }, NOW);
});

describe('the levels of an agent account', () => {
  it("are one of its models and one of its efforts, and the workspace's repos run with them", async () => {
    // Act
    await setAgentLevel('jefa', 'claude', 'northwind', { level: 'fast', model: 'haiku', effort: null });
    await setAgentLevel('jefa', 'claude', 'northwind', { level: 'balanced', model: 'sonnet', effort: 'medium' });
    const gone = await setAgentLevel('jefa', 'claude', 'northwind', { level: 'advanced', model: 'gpt-9' }).catch((error: Error) => error.message);
    const effort = await setAgentLevel('jefa', 'claude', 'northwind', { level: 'advanced', model: 'opus', effort: 'max' }).catch(
      (error: Error) => error.message,
    );
    const view = await modelsPageView('default');
    const [entry] = await loadRepos();

    // Assert
    expect(gone).toBe('Ese modelo no está entre los que se usan de la cuenta.');
    expect(effort).toBe('Ese esfuerzo no existe.');
    expect(view.agents[0]).toMatchObject({
      integration: 'claude',
      account: 'northwind',
      levels: { fast: { model: 'haiku' }, balanced: { model: 'sonnet', effort: 'medium' } },
      missing: ['advanced'],
    });
    expect(entry!.agent).toEqual({ levels: { fast: { model: 'haiku' }, balanced: { model: 'sonnet', effort: 'medium' } } });
    expect((await readSettingsLog()).at(0)).toMatchObject({ what: 'Agente y modelos · northwind · Equilibrado', from: 'sin elegir', to: 'sonnet · medium' });
  });
});

// So a workspace doesn't stop taking work when it gets a new Claude account.
describe('a Claude account that joins a workspace', () => {
  it('gets the levels ronin ran with, keeping the ones it had', async () => {
    // Arrange
    await db()
      .insertInto('connections')
      .values({
        integration: 'claude',
        name: 'Claude segunda',
        roles: ['agent'],
        credential_kind: 'subscription',
        config: JSON.stringify({ account: 'segunda' }),
      })
      .execute();
    await db()
      .insertInto('agent_levels')
      .values({ integration: 'claude', account: 'segunda', level: 'fast', model: 'haiku', effort: null, updated_by: 'jefa' })
      .execute();

    // Act
    await useClaudeAgent(db(), 'jefa', 'default', 'segunda');
    const levels = await db().selectFrom('agent_levels').select(['integration', 'account', 'level', 'model', 'effort']).orderBy(['account', 'level']).execute();

    // Assert
    expect(levels).toEqual([
      { integration: 'claude', account: 'segunda', level: 'advanced', model: 'opus', effort: 'high' },
      { integration: 'claude', account: 'segunda', level: 'balanced', model: 'sonnet', effort: 'medium' },
      { integration: 'claude', account: 'segunda', level: 'fast', model: 'haiku', effort: null },
    ]);
  });
});

describe("a workspace's level and exceptions", () => {
  it("shows ronin's exceptions for each of its agents, and the level it chose", async () => {
    // Act
    const view = await setWorkspaceLevel('jefa', 'default', { level: 'advanced' });
    const bad = await setWorkspaceLevel('jefa', 'default', { level: 'turbo' }).catch((error: Error) => error.message);

    // Assert
    expect(view.level).toBe('advanced');
    expect(view.exceptions).toContainEqual({ task: 'live-edit', integration: 'claude', level: 'fast', ronin: true });
    expect(bad).toBe('Ese nivel no existe.');
  });

  it("gives a task another level, takes ronin's away, and puts ronin's back when set to it", async () => {
    // Act
    await setTaskLevel('jefa', 'default', { task: 'review-pr', integration: 'claude', level: 'ultra' });
    await setTaskLevel('jefa', 'default', { task: 'live-edit', integration: 'claude', level: null });
    await setTaskLevel('jefa', 'default', { task: 'pr-question', integration: 'claude', level: 'balanced' });
    const back = await setTaskLevel('jefa', 'default', { task: 'pr-question', integration: 'claude', level: 'fast' });
    const [entry] = await loadRepos();
    const unknown = await setTaskLevel('jefa', 'default', { task: 'otra', integration: 'claude', level: 'fast' }).catch((error: Error) => error.message);

    // Assert
    expect(back.exceptions.filter((e) => ['review-pr', 'live-edit', 'pr-question'].includes(e.task))).toEqual([
      { task: 'review-pr', integration: 'claude', level: 'ultra', ronin: false },
      { task: 'pr-question', integration: 'claude', level: 'fast', ronin: true },
    ]);
    expect(entry!.agent?.tasks).toEqual({ 'review-pr': 'ultra', 'live-edit': null });
    expect(unknown).toBe('Ese tipo de tarea no existe.');
  });

  // Last: it puts the workspace on Codex.
  it("runs a Codex workspace with its Codex account's levels and its exceptions with Codex", async () => {
    // Arrange
    await useCodexAgent(db(), 'jefa', 'default', { account: 'equipo', codexHome: '/codex/equipo' });
    await recordAgentModels('codex', 'equipo', { models: [{ value: 'gpt-9-luna', name: 'GPT-9-Luna', default: true, efforts: ['low', 'medium'] }] }, NOW);
    await setAgentLevel('jefa', 'codex', 'equipo', { level: 'balanced', model: 'gpt-9-luna', effort: 'low' });
    await setTaskLevel('jefa', 'default', { task: 'plan', integration: 'codex', level: 'fast' });

    // Act
    const claude = await setAgentLevel('jefa', 'codex', 'equipo', { level: 'fast', model: 'opus' }).catch((error: Error) => error.message);
    const [entry] = await loadRepos();

    // Assert
    expect(claude).toBe('Ese modelo no está entre los que se usan de la cuenta.');
    expect(entry!.codex).toEqual({ account: 'equipo', home: '/codex/equipo' });
    expect(entry!.agent).toMatchObject({ levels: { balanced: { model: 'gpt-9-luna', effort: 'low' } }, tasks: { plan: 'fast' } });
  });
});
