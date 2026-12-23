import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '@platform/config/config.js';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';

const at = vi.hoisted(() => ({ db: null as unknown, log: [] as Array<{ what: string; from: string; to: string }> }));
vi.mock('@platform/db/db.js', async (original) => ({ ...(await original<object>()), getDb: () => at.db }));
vi.mock('../settings.js', async (original) => ({
  ...(await original<object>()),
  record: async (entry: { what: string; from: string; to: string }) => void at.log.push({ what: entry.what, from: entry.from, to: entry.to }),
}));

const { checkWorkspaceGateway, connectWorkspaceGateway, editWorkspaceGateway, removeWorkspaceGateway, workspaceGatewayState } = await import('../gateways.js');
const { agentGatewayOf, claudeGatewayOf } = await import('@platform/claude/claude-tokens.js');
const { codexAccountsView } = await import('../codex-accounts.js');
const { agentModelsOf } = await import('@platform/agents/agent-models.js');
const { quotaFor, recordQuota } = await import('@platform/quotas/quotas.js');

const KEY = 'clave-de-las-conexiones';
const mutable = config as unknown as { connectionsKey: string };

// A gateway that answers its models, and its key's budget when `budget`.
function gateway(opts: { status?: number; budget?: { spend: number; max_budget: number } } = {}) {
  return (async (url: string) => {
    const path = new URL(url).pathname;
    if (path === '/v1/models')
      return new Response(JSON.stringify({ data: [{ id: 'claude-sonnet-4-5' }, { id: 'claude-haiku-4-5' }, { id: 'gpt-5' }] }), { status: opts.status ?? 200 });
    if (path === '/key/info' && opts.budget) return new Response(JSON.stringify({ info: opts.budget }), { status: 200 });

    return new Response('no', { status: 404 });
  }) as typeof fetch;
}

// A workspace's Claude through a gateway (#1302), against a real Postgres.
// Invented data: the workspace Tienda, a gateway at gateway.example.com.
describe.skipIf(!TEST_DATABASE_URL)("a workspace's gateway", () => {
  let db: Db;
  let drop: () => Promise<void>;
  const saved = mutable.connectionsKey;
  const body = { name: 'Claude · gateway del equipo', url: 'https://gateway.example.com/', key: 'sk-prueba' };

  beforeAll(async () => {
    ({ db, drop } = await testDb());
    at.db = db;
  });
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of ['events', 'quotas', 'agent_levels', 'agent_models', 'workspace_agents', 'projects', 'workspaces', 'connections'] as const)
      await db.deleteFrom(table).execute();
    at.log.length = 0;
    mutable.connectionsKey = KEY;
    await db.insertInto('workspaces').values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}' }).execute();
  });
  afterEach(() => {
    mutable.connectionsKey = saved;
  });

  it('checks it, keeps its key sealed and its models, and puts it in the workspace', async () => {
    // Act
    const { id } = await connectWorkspaceGateway('ana', 'tienda', body, gateway());

    // Assert
    const connection = await db.selectFrom('connections').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
    expect([connection.name, connection.credential_kind, connection.config]).toEqual([
      'Claude · gateway del equipo',
      'gateway',
      { account: `gateway-${id}`, baseUrl: 'https://gateway.example.com' },
    ]);
    expect(connection.credential_sealed).not.toContain('sk-prueba');
    expect(await claudeGatewayOf(`gateway-${id}`)).toMatchObject({ baseUrl: 'https://gateway.example.com', key: 'sk-prueba' });
    expect((await agentModelsOf('claude', `gateway-${id}`))?.models.map((m) => m.value)).toEqual(['claude-sonnet-4-5', 'claude-haiku-4-5', 'gpt-5']);
    const agents = await db.selectFrom('workspace_agents').select('connection_id').execute();
    expect(agents.map((a) => String(a.connection_id))).toEqual([id]);
  });

  it('keeps nothing when the gateway refuses the key, and says so', async () => {
    // Act
    const error = await connectWorkspaceGateway('ana', 'tienda', body, gateway({ status: 401 })).catch((e: Error) => e);

    // Assert
    expect((error as Error).message).toBe('El gateway respondió 401: la clave no es válida. Revísala y vuelve a intentarlo.');
    expect(await db.selectFrom('connections').select('id').execute()).toEqual([]);
  });

  it('asks for what is missing before calling the gateway', async () => {
    // Act
    const errors = await Promise.all(
      [
        { ...body, name: '' },
        { ...body, url: 'gateway' },
        { ...body, key: '' },
      ].map((b) => connectWorkspaceGateway('ana', 'tienda', b, gateway()).catch((e: Error) => e.message)),
    );

    // Assert
    expect(errors).toEqual([
      'Falta el nombre de la conexión.',
      'Esa URL no sirve: va con https:// o http://, como https://gateway.example.com.',
      'Falta la clave del gateway.',
    ]);
  });

  it("names Claude's aliases after the account's levels", async () => {
    // Arrange
    const { id } = await connectWorkspaceGateway('ana', 'tienda', body, gateway());
    await db
      .insertInto('agent_levels')
      .values([
        { integration: 'claude', account: `gateway-${id}`, level: 'fast', model: 'claude-haiku-4-5', updated_by: 'ana' },
        { integration: 'claude', account: `gateway-${id}`, level: 'advanced', model: 'gpt-5', updated_by: 'ana' },
      ])
      .execute();

    // Act
    const read = await claudeGatewayOf(`gateway-${id}`);

    // Assert
    expect(read?.aliases).toEqual({ opus: 'gpt-5', sonnet: undefined, haiku: 'claude-haiku-4-5' });
  });

  it('shows the budget the key has left, and out when it spent it', async () => {
    // Arrange
    const { id } = await connectWorkspaceGateway('ana', 'tienda', body, gateway());

    // Act
    const [ok, out] = await Promise.all([
      workspaceGatewayState('tienda', id, gateway({ budget: { spend: 18.4, max_budget: 50 } })),
      workspaceGatewayState('tienda', id, gateway({ budget: { spend: 50, max_budget: 50 } })),
    ]);

    // Assert
    expect([ok.state, ok.budget, ok.models]).toEqual(['ok', { spent: 18.4, max: 50 }, 3]);
    expect(out.state).toBe('out');
  });

  it('takes work again when it answers after turning the key down', async () => {
    // Arrange
    const { id } = await connectWorkspaceGateway('ana', 'tienda', body, gateway());
    await recordQuota({
      resource: `claude:gateway-${id}`,
      state: 'exhausted',
      source: 'claude-run',
      resetAt: new Date(Date.now() + 3_600_000).toISOString(),
      measuredAt: new Date().toISOString(),
    });

    // Act
    const state = await checkWorkspaceGateway('ana', 'tienda', id, gateway());

    // Assert
    expect(state.state).toBe('ok');
    expect((await quotaFor(`claude:gateway-${id}`)).state).toBe('available');
  });

  it('edits its URL and key, checking them again', async () => {
    // Arrange
    const { id } = await connectWorkspaceGateway('ana', 'tienda', body, gateway());

    // Act
    await editWorkspaceGateway('ana', 'tienda', id, { url: 'https://otro.example.com', key: 'sk-nueva' }, gateway());

    // Assert
    expect(await claudeGatewayOf(`gateway-${id}`)).toMatchObject({ baseUrl: 'https://otro.example.com', key: 'sk-nueva' });
  });

  it('takes it out of the workspace and forgets its key', async () => {
    // Arrange
    const { id } = await connectWorkspaceGateway('ana', 'tienda', body, gateway());

    // Act
    await removeWorkspaceGateway('ana', 'tienda', id);

    // Assert
    expect(await db.selectFrom('workspace_agents').select('connection_id').execute()).toEqual([]);
    expect(await claudeGatewayOf(`gateway-${id}`)).toBeNull();
  });

  it("connects Codex's too: its models with Codex's efforts for OpenAI's, and not as an account to sign in to", async () => {
    // Act
    const { id } = await connectWorkspaceGateway('ana', 'tienda', { ...body, name: 'Codex · gateway del equipo', agent: 'codex' }, gateway());

    // Assert
    const connection = await db.selectFrom('connections').select(['integration', 'credential_kind']).where('id', '=', id).executeTakeFirstOrThrow();
    expect(connection).toEqual({ integration: 'codex', credential_kind: 'gateway' });
    expect(await agentGatewayOf('codex', `gateway-${id}`)).toEqual({ baseUrl: 'https://gateway.example.com', key: 'sk-prueba' });
    expect(await claudeGatewayOf(`gateway-${id}`)).toBeNull();
    const models = (await agentModelsOf('codex', `gateway-${id}`))?.models ?? [];
    expect(models.map((m) => [m.value, m.efforts.length > 0])).toEqual([
      ['claude-sonnet-4-5', false],
      ['claude-haiku-4-5', false],
      ['gpt-5', true],
    ]);
    expect((await codexAccountsView()).accounts.map((a) => a.account)).not.toContain(`gateway-${id}`);
    expect(at.log.at(-1)?.what).toBe('Workspaces · tienda · Codex');
  });
});
