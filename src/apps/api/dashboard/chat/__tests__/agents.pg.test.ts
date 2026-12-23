import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import { recordAgentModels } from '@platform/agents/agent-models.js';
import { recordQuota } from '@platform/quotas/quotas.js';
import type { Access, WorkspaceScope } from '@domains/access/types.js';
import { addMessage, getSession, startConversation } from '@domains/chat/store.js';
import type { Conversation } from '@domains/chat/types.js';
import type { ChatSessionChosen, ChatView } from '../types.js';

// The agent connection of a person's session of the chat (#1302), on a real
// database. Invented data: the workspace Tienda runs on the subscription
// «acme», and has a gateway and a Codex account.

const REPO = 'northwind/shoppingcart';
let db: Db | null = null;

vi.mock('@platform/db/db.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/db/db.js')>()),
  getDb: () => db,
}));
vi.mock('@platform/config/repos.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/repos.js')>()),
  loadRepos: async () => [{ productRepo: REPO, productRepoPath: `/repos/${REPO}/repo`, claudeConfigDir: '/claude/acme' }],
}));
vi.mock('@platform/workers/worker-launch.js', () => ({ launchWorker: () => {} }));

const { chatRoutes } = await import('../routes.js');

const access: Access = { admin: false, repos: [{ repo: REPO, role: 'todo', perms: { notas: true, aprobar: true, acciones: true, desplegar: false } }] };
const scope: WorkspaceScope = { current: 'tienda', list: [] };
const call = (path: string, init?: RequestInit) => chatRoutes().request(path, init, { session: { login: 'ana-dev', token: 't' }, access, scope } as never);
const choose = (body: Record<string, unknown>) =>
  call('/session', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

describe.skipIf(!TEST_DATABASE_URL)('the agent connection of a session of the chat (#1302)', () => {
  let drop: () => Promise<void>;
  let conversation: Conversation;
  const ids = { acme: '', gateway: '', codex: '' };

  beforeAll(async () => {
    const made = await testDb();
    db = made.db;
    drop = made.drop;
    const connection = async (integration: string, name: string, kind: string, config: Record<string, unknown>) =>
      String(
        (
          await db!
            .insertInto('connections')
            .values({ integration, name, roles: ['agent'], actor_profile: 'service_account', credential_kind: kind, config: JSON.stringify(config) })
            .returning('id')
            .executeTakeFirstOrThrow()
        ).id,
      );
    ids.acme = await connection('claude', 'Claude · acme', 'subscription', { account: 'acme', claudeConfigDir: '/claude/acme' });
    ids.gateway = await connection('claude', 'Claude · gateway del equipo', 'gateway', { account: 'gateway-1', baseUrl: 'https://gateway.example.com' });
    ids.codex = await connection('codex', 'Codex · equipo', 'subscription', { account: 'equipo', codexHome: '/codex/equipo' });
    const { id: workspaceId } = await db
      .insertInto('workspaces')
      .values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}', default_agent_connection_id: ids.acme })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('workspace_agents')
      .values(Object.values(ids).map((connection_id) => ({ workspace_id: workspaceId, connection_id })))
      .execute();
    await db.insertInto('projects').values({ workspace_id: workspaceId, repo: REPO, config: '{}' }).execute();
    await recordAgentModels('claude', 'gateway-1', {
      models: [
        { value: 'claude-sonnet-4-5', name: 'claude-sonnet-4-5', provider: 'anthropic', efforts: ['low', 'high'] },
        { value: 'gpt-5', name: 'gpt-5', provider: 'openai', efforts: [] },
      ],
    });
    conversation = await startConversation(db, { workspaceId, owner: 'ana-dev', repo: REPO, text: 'Ideas para el envío' });
  });
  afterAll(async () => drop());

  beforeEach(async () => {
    await db!.updateTable('conversation_sessions').set({ connection_id: null, model: null, effort: null, agent: null, agent_session: null }).execute();
    await db!.deleteFrom('conversation_messages').where('kind', '=', 'system').execute();
    await db!.deleteFrom('quotas').execute();
  });

  it("offers the workspace's connections, says which runs it and which can't now", async () => {
    // Arrange
    await recordQuota({ resource: 'codex:equipo', state: 'exhausted', source: 'test', resetAt: '2099-01-01T15:30:00Z', measuredAt: new Date().toISOString() });

    // Act
    const view = (await (await call(`/?conversation=${conversation.id}`)).json()) as ChatView;

    // Assert
    expect(view.options.agents).toEqual([
      { id: ids.acme, name: 'Claude · acme', agent: 'claude', how: 'subscription', default: true, why: null, keeps: true },
      { id: ids.gateway, name: 'Claude · gateway del equipo', agent: 'claude', how: 'gateway', default: false, why: null, keeps: true },
      { id: ids.codex, name: 'Codex · equipo', agent: 'codex', how: 'account', default: false, why: 'Sin cuota hasta las 15:30 UTC', keeps: true },
    ]);
    expect(view.session.agent).toBe(ids.acme);
  });

  it("runs with the connection chosen, at its own models, and the default's again as none", async () => {
    // Act
    const chosen = (await (await choose({ conversation: conversation.id, agent: ids.gateway })).json()) as ChatSessionChosen;
    const view = (await (await call(`/?conversation=${conversation.id}`)).json()) as ChatView;
    const back = (await (await choose({ conversation: conversation.id, agent: ids.acme })).json()) as ChatSessionChosen;

    // Assert
    expect(chosen.session.agent).toBe(ids.gateway);
    expect(view.options.models.map((m) => m.id)).toEqual(['claude-sonnet-4-5', 'gpt-5']);
    expect(back.session.agent).toBe(ids.acme);
    expect(await getSession(db!, conversation.id, 'ana-dev')).toMatchObject({ connectionId: null });
  });

  it('takes a model of the new connection with it, and refuses one outside the workspace', async () => {
    // Act
    const both = (await (await choose({ conversation: conversation.id, agent: ids.gateway, model: 'gpt-5' })).json()) as ChatSessionChosen;
    const refused = await choose({ conversation: conversation.id, agent: '999999' });

    // Assert
    expect(both.session).toMatchObject({ agent: ids.gateway, model: 'gpt-5' });
    expect([refused.status, ((await refused.json()) as { error: string }).error]).toEqual([400, 'Esa conexión no está en el workspace.']);
  });

  it('says which connections go on with the session, and marks the move where it happened', async () => {
    // Arrange
    await choose({ conversation: conversation.id, model: 'opus' });
    await addMessage(db!, conversation, { kind: 'person', author: 'ana-dev', text: '¿Dónde se calcula el envío gratis?', status: 'done' });
    await db!.updateTable('conversation_sessions').set({ agent: 'claude', agent_session: 's-1' }).execute();
    await recordAgentModels('claude', 'gateway-1', {
      models: [
        { value: 'gpt-5', name: 'gpt-5', provider: 'openai', efforts: [] },
        { value: 'claude-sonnet-4-5', name: 'claude-sonnet-4-5', provider: 'anthropic', efforts: ['low'] },
      ],
    });
    // The gateway's levels are another provider's.
    await db!
      .insertInto('agent_levels')
      .values(
        (['fast', 'balanced', 'advanced'] as const).map((level) => ({ integration: 'claude', account: 'gateway-1', level, model: 'gpt-5', updated_by: 'ana' })),
      )
      .onConflict((oc) => oc.doNothing())
      .execute();
    const before = (await (await call(`/?conversation=${conversation.id}`)).json()) as ChatView;

    // Act
    await choose({ conversation: conversation.id, agent: ids.gateway, model: 'claude-sonnet-4-5' });
    await choose({ conversation: conversation.id, agent: ids.codex });
    const view = (await (await call(`/?conversation=${conversation.id}`)).json()) as ChatView;

    // Assert
    expect(before.options.agents.map((a) => [a.name, a.keeps])).toEqual([
      ['Claude · acme', true],
      ['Claude · gateway del equipo', false],
      ['Codex · equipo', false],
    ]);
    expect(before.session.handover).toBeGreaterThan(0);
    const marks = view.messages.map((m) => m.text).filter((text) => text.startsWith('Ahora con'));
    expect(marks).toEqual([
      'Ahora con Claude · gateway del equipo: sigue la misma sesión.',
      expect.stringMatching(/^Ahora con Codex · equipo: recibe lo que se dijo en la conversación, (menos de mil|unos \d+ mil) tokens\.$/),
    ]);
  });
});
