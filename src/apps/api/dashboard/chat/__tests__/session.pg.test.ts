import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import { chooseAgentModels, recordAgentModels } from '@platform/agents/agent-models.js';
import type { Access, WorkspaceScope } from '@domains/access/types.js';
import { getSession, startConversation } from '@domains/chat/store.js';
import type { Conversation } from '@domains/chat/types.js';
import type { ChatHistory, ChatSessionChosen, ChatView } from '../types.js';

// What a person chooses for their session of the chat (PATCH
// /api/chat/session), on a real database: the model and its effort, and the
// mode, by who may write and nobody else.

const REPO = 'northwind/shoppingcart';
const OTHER = 'contoso/contoso';
let db: Db | null = null;

vi.mock('@platform/db/db.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/db/db.js')>()),
  getDb: () => db,
}));
vi.mock('@platform/config/repos.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/repos.js')>()),
  loadRepos: async () => [{ productRepo: REPO, agent: { tiers: { normal: { model: 'sonnet', effort: 'medium' } } } }, { productRepo: OTHER }],
}));
vi.mock('@platform/workers/worker-launch.js', () => ({ launchWorker: () => {} }));
// Issue 12 has the open PR 51; issue 13, none.
vi.mock('@apps/api/dashboard/items/service.js', () => ({
  itemRef: async (access: Access, id: string) => {
    const match = /^northwind\/shoppingcart#(\d+)$/.exec(id);
    if (!match || !access.repos.some((r) => r.repo === REPO)) return null;
    const number = Number(match[1]);
    const gh = { issues: [], prs: [{ number: 51, headRefName: 'arregla-el-carrito' }], prIssue: { 51: 12 } };
    const ref = number === 51 ? { kind: 'pr', number, issue: 12 } : { kind: 'issue', number, ...(number === 12 ? { pr: 51 } : {}) };

    return { entry: { productRepo: REPO }, ref, gh, changedSince: 0 };
  },
}));

const { chatRoutes } = await import('../routes.js');

const member = (acciones = true, repo = REPO): Access => ({
  admin: false,
  repos: [{ repo, role: 'todo', perms: { notas: true, aprobar: true, acciones, desplegar: false } }],
});
const scope: WorkspaceScope = { current: 'tienda', list: [] };

const call = (path: string, init?: RequestInit, login = 'ana-dev', access = member()) =>
  chatRoutes().request(path, init, { session: { login, token: 't' }, access, scope } as never);
const choose = (body: Record<string, unknown>, login?: string, access?: Access) =>
  call('/session', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, login, access);
const errorOf = async (res: Response) => [res.status, ((await res.json()) as { error: string }).error];
const item = (n: number) => `${REPO}#${n}`;

describe.skipIf(!TEST_DATABASE_URL)("the person's choice for their session of the chat", () => {
  let drop: () => Promise<void>;
  let workspaceId: string;
  let own: Conversation;

  beforeAll(async () => {
    const made = await testDb();
    db = made.db;
    drop = made.drop;
    ({ id: workspaceId } = await db
      .insertInto('workspaces')
      .values({ slug: 'tienda', name: 'Tienda', issues_connection_id: null, code_connection_id: null, issues_scope: '{}', default_agent_connection_id: null })
      .returning('id')
      .executeTakeFirstOrThrow());
    own = await startConversation(db, { workspaceId, owner: 'ana-dev', repo: REPO, text: 'Ideas para el envío' });
  });

  afterAll(async () => {
    await drop();
  });

  it("keeps the model and effort chosen in an item's conversation, made by it, for that person only", async () => {
    // Act
    const res = await choose({ item: item(13), model: 'haiku', effort: 'high' });
    const chosen = (await res.json()) as ChatSessionChosen;
    const view = (await (await call(`/?item=${encodeURIComponent(item(13))}`)).json()) as ChatView;
    const theirs = (await (await call(`/?item=${encodeURIComponent(item(13))}`, undefined, 'luis-qa')).json()) as ChatView;

    // Assert
    expect(res.status).toBe(200);
    expect(chosen).toEqual({ conversation: view.id, session: expect.objectContaining({ mode: 'ask', model: 'haiku', effort: 'high' }) });
    expect(view.session).toMatchObject({ model: 'haiku', effort: 'high' });
    // ronin's level for the chat (#1137), Equilibrado, by Claude's name.
    expect(theirs.session.model).toBe('sonnet');
  });

  it("changes the effort alone, and keeps it when the new model takes it, or else the model's own", async () => {
    // Arrange
    const { repoAccount } = await import('@platform/agents/repo-agent.js');
    await choose({ conversation: own.id, effort: 'xhigh' });

    // Act
    const kept = (await (await choose({ conversation: own.id, model: 'opus' })).json()) as ChatSessionChosen;
    await recordAgentModels('claude', repoAccount(null).account, {
      models: [
        { value: 'opus', name: 'Opus 5.5', efforts: ['low', 'medium', 'xhigh'] },
        { value: 'haiku', name: 'Haiku 4.5', efforts: ['low', 'medium'] },
      ],
    });
    const fitted = (await (await choose({ conversation: own.id, model: 'haiku' })).json()) as ChatSessionChosen;
    const refused = await choose({ conversation: own.id, effort: 'max' });
    const unknown = await choose({ conversation: own.id, model: 'gpt-9' });

    // Assert
    expect(kept.session).toMatchObject({ model: 'opus', effort: 'xhigh' });
    expect(fitted.session).toMatchObject({ model: 'haiku', effort: 'medium' });
    expect(await errorOf(refused)).toEqual([400, 'Ese esfuerzo no está disponible para el modelo.']);
    expect(await errorOf(unknown)).toEqual([400, 'Ese modelo no está disponible.']);
    expect(await getSession(db!, own.id, 'ana-dev')).toMatchObject({ model: 'haiku', effort: 'medium' });
  });

  it('goes on with a model the connection no longer uses until another is chosen (#1353)', async () => {
    // Arrange
    const { repoAccount } = await import('@platform/agents/repo-agent.js');
    const { account } = repoAccount(null);
    const models = ['opus', 'haiku', 'sonnet'].map((value) => ({ value, name: value, efforts: ['low', 'medium'] }));
    await recordAgentModels('claude', account, { models });
    await choose({ conversation: own.id, model: 'opus' });
    await chooseAgentModels('claude', account, { chosen: ['haiku', 'sonnet'], seen: ['opus', 'haiku', 'sonnet'] });
    const view = async () => (await (await call(`/?conversation=${own.id}`)).json()) as ChatView;

    // Act
    const running = await view();
    const effort = await choose({ conversation: own.id, effort: 'low' });
    await choose({ conversation: own.id, model: 'haiku' });
    const moved = await view();
    const back = await choose({ conversation: own.id, model: 'opus' });
    await db!.updateTable('agent_models').set({ chosen: null, seen: null }).execute();

    // Assert
    expect(running.session.model).toBe('opus');
    expect(running.options.models.map((m) => [m.id, m.removed ?? false])).toEqual([
      ['opus', true],
      ['haiku', false],
      ['sonnet', false],
    ]);
    expect(effort.status).toBe(200);
    expect(moved.options.models.map((m) => m.id)).toEqual(['haiku', 'sonnet']);
    expect(await errorOf(back)).toEqual([400, 'Ese modelo no está disponible.']);
  });

  it('lets Cambiar be chosen with an open branch, and refuses it without one, with the reason the page shows', async () => {
    // Act
    const branch = await choose({ item: item(12), mode: 'change' });
    const chosen = (await branch.json()) as ChatSessionChosen;
    const none = await choose({ item: item(13), mode: 'change' });
    const ask = await choose({ item: item(12), mode: 'ask' });

    // Assert
    expect(branch.status).toBe(200);
    expect(chosen.session.mode).toBe('change');
    expect(await errorOf(none)).toEqual([409, 'Este issue todavía no tiene rama.']);
    expect(ask.status).toBe(200);
  });

  it('starts in Cambiar where there is an open branch and the person may act, until they choose Preguntar (#1160)', async () => {
    // Arrange
    const modeOf = async (n: number, login: string, access?: Access) => {
      const res = await call(`/?item=${encodeURIComponent(item(n))}`, undefined, login, access);

      return ((await res.json()) as ChatView).session.mode;
    };

    // Act
    const before = [await modeOf(51, 'leo-dev'), await modeOf(12, 'leo-dev'), await modeOf(13, 'leo-dev'), await modeOf(51, 'eva-lectura', member(false))];
    await choose({ item: item(51), model: 'haiku' }, 'leo-dev');
    const otherChoice = await modeOf(51, 'leo-dev');
    await choose({ item: item(51), mode: 'ask' }, 'leo-dev');
    const after = await modeOf(51, 'leo-dev');

    // Assert
    expect(before).toEqual(['change', 'change', 'ask', 'ask']);
    expect([otherChoice, after]).toEqual(['change', 'ask']);
  });

  it("lets only who has the repo's actions choose, and keeps a person's own conversation to them", async () => {
    // Act
    const reader = await choose({ item: item(12), model: 'haiku' }, 'eva-lectura', member(false));
    const stranger = await choose({ item: item(12), model: 'haiku' }, 'zoe', member(true, OTHER));
    const admin = await choose({ conversation: own.id, model: 'haiku' }, 'luis-qa', { ...member(), admin: true });
    const bad = await choose({ item: item(12), mode: 'todo' });

    // Assert
    expect((await errorOf(reader))[0]).toBe(403);
    expect([stranger.status, admin.status]).toEqual([404, 404]);
    expect(await errorOf(bad)).toEqual([400, 'Ese modo no existe.']);
  });

  it('starts a conversation of the workspace when there is none yet, named by its first message', async () => {
    // Act
    const chosen = (await (await choose({ model: 'opus' })).json()) as ChatSessionChosen;
    const form = new FormData();
    for (const [key, value] of Object.entries({ clientId: 'm1', text: 'Cómo se calcula el envío', conversation: chosen.conversation })) form.append(key, value);
    const sent = await call('/messages', { method: 'POST', body: form });
    const history = (await (await call('/history')).json()) as ChatHistory;

    // Assert
    expect(sent.status).toBe(201);
    expect(chosen.session.model).toBe('opus');
    expect(history.conversations.find((c) => c.id === chosen.conversation)?.title).toBe('Cómo se calcula el envío');
  });
});
