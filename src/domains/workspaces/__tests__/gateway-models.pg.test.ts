import { beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '@platform/config/config.js';
import { useTestDb } from '@platform/db/use-test-db.js';

// Which of a gateway's models are used (#1353), against a real Postgres.
// Invented data: the workspace Tienda, a gateway at gateway.example.com.
const db = useTestDb(['events', 'quotas', 'agent_levels', 'agent_models', 'workspace_agents', 'projects', 'workspaces', 'connections']);

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
const log = vi.hoisted(() => [] as Array<{ from: string; to: string }>);
vi.mock('../settings.js', async (original) => ({
  ...(await original<object>()),
  record: async (entry: { from: string; to: string }) => void log.push({ from: entry.from, to: entry.to }),
}));

const { connectWorkspaceGateway, editWorkspaceGateway } = await import('../gateways.js');
const { chooseGatewayModels } = await import('../gateway-models.js');
const { setAgentLevel } = await import('../model-levels.js');
const { agentModelsOf } = await import('@platform/agents/agent-models.js');

const gateway = (...ids: string[]) =>
  (async (url: string) =>
    new URL(url).pathname === '/v1/models'
      ? new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }), { status: 200 })
      : new Response('no', { status: 404 })) as typeof fetch;
const BODY = { name: 'Claude · gateway del equipo', url: 'https://gateway.example.com', key: 'sk-prueba' };
const messageOf = (change: Promise<unknown>) =>
  change.then(
    () => null,
    (e: Error) => e.message,
  );

let id = '';
beforeEach(async () => {
  (config as unknown as { connectionsKey: string }).connectionsKey = 'clave-de-las-conexiones';
  await db().insertInto('workspaces').values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}' }).execute();
  ({ id } = await connectWorkspaceGateway('ana', 'tienda', BODY, gateway('claude-sonnet-4-5', 'claude-haiku-4-5', 'gpt-5')));
  log.length = 0;
});

const pick = (...models: string[]) => chooseGatewayModels('ana', 'tienda', id, { models });
const list = async () => (await agentModelsOf('claude', `gateway-${id}`))!;

describe("a gateway's models that are used", () => {
  it('are all of them until someone picks', async () => {
    // Act
    const before = await list();
    await pick('gpt-5', 'claude-sonnet-4-5');
    const after = await list();

    // Assert
    expect([before.chosen, before.fresh]).toEqual([null, []]);
    expect(after.chosen).toEqual(['claude-sonnet-4-5', 'gpt-5']);
    expect(after.models).toHaveLength(3);
    expect(log).toEqual([{ from: 'todos (3)', to: '2 de 3' }]);
  });

  it('stay as picked when the list is read again: the new ones wait, and say so', async () => {
    // Arrange
    await pick('claude-sonnet-4-5');

    // Act
    await editWorkspaceGateway('ana', 'tienda', id, { key: 'sk-otra' }, gateway('claude-sonnet-4-5', 'claude-haiku-4-5', 'gpt-5', 'gpt-6'));
    const read = await list();
    await pick('claude-sonnet-4-5');
    const seen = await list();

    // Assert
    expect([read.chosen, read.fresh]).toEqual([['claude-sonnet-4-5'], ['gpt-6']]);
    expect(seen.fresh).toEqual([]);
  });

  it('are all of them again when none of the picked ones is left', async () => {
    // Arrange
    await pick('gpt-5');

    // Act
    await editWorkspaceGateway('ana', 'tienda', id, { key: 'sk-otra' }, gateway('claude-sonnet-4-5'));
    const read = await list();

    // Assert
    expect([read.chosen, read.fresh]).toEqual([null, []]);
  });

  it("keep the one a level runs with, and a level takes only one that's used", async () => {
    // Arrange
    await setAgentLevel('ana', 'claude', `gateway-${id}`, { level: 'fast', model: 'claude-haiku-4-5' });

    // Act
    const inUse = await messageOf(pick('gpt-5'));
    await pick('claude-haiku-4-5', 'claude-sonnet-4-5');
    const notUsed = await messageOf(setAgentLevel('ana', 'claude', `gateway-${id}`, { level: 'fast', model: 'gpt-5' }));
    await setAgentLevel('ana', 'claude', `gateway-${id}`, { level: 'fast', model: 'claude-sonnet-4-5' });
    const freed = await messageOf(pick('claude-sonnet-4-5'));

    // Assert
    expect(inUse).toBe('claude-haiku-4-5 no se puede quitar: es el modelo de Rápido. Elige antes otro para ese nivel.');
    expect(notUsed).toBe('Ese modelo no está entre los que se usan de la cuenta.');
    expect(freed).toBeNull();
  });

  it('are at least one, and of the gateway', async () => {
    // Act
    const refused = [
      await messageOf(pick()),
      await messageOf(pick('gpt-5', 'gpt-9')),
      await messageOf(chooseGatewayModels('ana', 'tienda', '999', { models: ['gpt-5'] })),
    ];

    // Assert
    expect(refused).toEqual([
      'Elige al menos un modelo.',
      'Uno de esos modelos ya no está en el gateway. Actualiza la lista y vuelve a elegir.',
      'Tienda no tiene ese gateway.',
    ]);
  });
});
