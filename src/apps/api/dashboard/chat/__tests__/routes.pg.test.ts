import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import { recordAgentModels } from '@platform/agents/agent-models.js';
import type { Access, WorkspaceScope } from '@domains/access/types.js';
import { addMessage, openConversation, startConversation, updateMessage, updateSession } from '@domains/chat/store.js';
import type { ChatRef, Conversation } from '@domains/chat/types.js';
import { askChatAction, leaveCard } from '@domains/chat/actions/store.js';
import type { ChatHistory, ChatView } from '../types.js';

// What the dashboard reads of the chat, on a real database: each
// conversation to who may see it, and to nobody else.

const REPO = 'northwind/shoppingcart';
const OTHER = 'contoso/contoso';
const COMMENT: ChatRef = { kind: 'comment', source: 'comment', id: '31', author: 'luis-qa', said: [{ author: 'luis-qa', body: 'Falta el test.' }] };
let db: Db | null = null;

vi.mock('@platform/db/db.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/db/db.js')>()),
  getDb: () => db,
}));
vi.mock('@platform/config/repos.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/repos.js')>()),
  // Its normal level by size, as ronin's defaults say it: the page gets the agent's name.
  loadRepos: async () => [{ productRepo: REPO, agent: { tiers: { normal: { model: 'medium', effort: 'medium' } } } }, { productRepo: OTHER }],
}));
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

const call = (path: string, login = 'ana-dev', access = member(), init?: RequestInit) =>
  chatRoutes().request(path, init, { session: { login, token: 't' }, access, scope } as never);
const read = async (path: string, login?: string, access?: Access) => (await (await call(path, login, access)).json()) as ChatView;
const of = (n: number) => `/?item=${encodeURIComponent(`${REPO}#${n}`)}`;
const markAsRead = (id: string, n: unknown, login?: string) =>
  call(`/${id}/read`, login, member(), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ n }) });

describe.skipIf(!TEST_DATABASE_URL)("the chat's routes", () => {
  let drop: () => Promise<void>;
  let shared: Conversation;
  let own: Conversation;

  beforeAll(async () => {
    const made = await testDb();
    db = made.db;
    drop = made.drop;
    const { id: workspaceId } = await db
      .insertInto('workspaces')
      .values({ slug: 'tienda', name: 'Tienda', issues_connection_id: null, code_connection_id: null, issues_scope: '{}', default_agent_connection_id: null })
      .returning('id')
      .executeTakeFirstOrThrow();

    shared = await openConversation(db, REPO, { item: `${REPO}#12`, kind: 'issue', related: [] });
    await addMessage(db, shared, {
      kind: 'person',
      author: 'ana-dev',
      text: '¿Por qué falla el cupón?',
      status: 'done',
      mode: 'ask',
      refs: [COMMENT],
      attachments: [{ name: 'carrito.png', type: 'image/png', size: 10, path: '/datos/secreto/carrito.png' }],
    });
    await addMessage(db, shared, { kind: 'ronin', sessionLogin: 'ana-dev', replyTo: 1, text: 'Porque vence antes.', status: 'done' });
    await addMessage(db, shared, { kind: 'system', text: 'Contexto nuevo', status: 'notice', visibleTo: 'ana-dev' });

    own = await startConversation(db, { workspaceId, owner: 'ana-dev', repo: REPO, text: 'Ideas para el envío' });
    await addMessage(db, own, { kind: 'person', author: 'ana-dev', text: 'Ideas para el envío', status: 'queued' });
  });

  afterAll(async () => {
    await drop();
  });

  it('show an issue and its PR the same conversation, with the branch ronin may change', async () => {
    // Act
    const issue = await read(of(12));
    const change = await read(of(51));

    // Assert
    expect(issue).toMatchObject({ id: shared.id, kind: 'item', branch: 'arregla-el-carrito', canWrite: true, more: false });
    expect(issue.options.change).toEqual({ allowed: true, reason: null });
    expect(change.id).toBe(shared.id);
  });

  it('show each message as the page draws it, never where its files are kept', async () => {
    // Act
    const res = await call(of(12));
    const raw = await res.text();
    const { messages } = JSON.parse(raw) as ChatView;

    // Assert
    expect(messages).toEqual([
      expect.objectContaining({
        n: 1,
        id: '1',
        login: 'ana-dev',
        fromAgent: false,
        mode: 'ask',
        refs: [COMMENT],
        files: [{ name: 'carrito.png', size: 10, href: `/api/chat/${shared.id}/files/1/0` }],
      }),
      expect.objectContaining({ n: 2, author: 'ronin', login: null, fromAgent: true, replyTo: 1, text: 'Porque vence antes.' }),
      expect.objectContaining({ n: 3, status: 'notice', text: 'Contexto nuevo' }),
    ]);
    expect(raw).not.toContain('secreto');
  });

  it('keep the lines that are only for someone to them', async () => {
    // Act
    const { messages } = await read(of(12), 'luis-qa');

    // Assert
    expect(messages.map((m) => m.n)).toEqual([1, 2]);
  });

  it('show an item nobody wrote in yet the same way, empty, and write nothing', async () => {
    // Act
    const view = await read(of(13));

    // Assert
    expect(view).toMatchObject({ id: null, messages: [], unread: false, branch: null, session: { mode: 'ask', context: null, working: null, waiting: null } });
    expect(view.options.change).toEqual({ allowed: false, reason: 'Este issue todavía no tiene rama.' });
    expect(view.options.files).toMatchObject({ max: 5 });
    expect(await db!.selectFrom('conversation_items').select('item').where('item', '=', `${REPO}#13`).execute()).toEqual([]);
  });

  it('let who only sees the repo read, and say they can not write', async () => {
    // Act
    const view = await read(of(12), 'eva-lectura', member(false));
    const stranger = await call(of(12), 'zoe', member(true, OTHER));
    const byId = await call(`/?conversation=${shared.id}`, 'zoe', member(true, OTHER));

    // Assert
    expect(view).toMatchObject({ id: shared.id, canWrite: false });
    expect(view.options.change.allowed).toBe(false);
    expect([stranger.status, byId.status]).toEqual([404, 404]);
  });

  it("keep a person's own conversation to them, admins included, as if it was not there", async () => {
    // Arrange
    const path = `/?conversation=${own.id}`;

    // Act
    const mine = await read(path);
    const admin = await call(path, 'luis-qa', { ...member(), admin: true });
    const missing = await call('/?conversation=00000000-0000-4000-8000-000000000000');
    const noLonger = await call(path, 'ana-dev', member(true, OTHER));
    const theirRead = await markAsRead(own.id, 1, 'luis-qa');

    // Assert
    expect(mine).toMatchObject({ id: own.id, kind: 'workspace', title: 'Ideas para el envío', branch: null });
    expect([admin.status, noLonger.status, theirRead.status]).toEqual([404, 404, 404]);
    expect(await admin.json()).toEqual(await missing.json());
  });

  it("list a person's own conversations, and nobody else's", async () => {
    // Act
    const mine = (await (await call('/history')).json()) as ChatHistory;
    const theirs = (await (await call('/history', 'luis-qa')).json()) as ChatHistory;

    // Assert
    expect(mine).toEqual({
      conversations: [{ id: own.id, title: 'Ideas para el envío', activeAt: expect.any(String), unread: false, busy: true }],
      more: false,
    });
    expect(theirs).toEqual({ conversations: [], more: false });
  });

  it('give a new conversation of the workspace what the page needs to write it', async () => {
    // Act
    const view = await read('/');

    // Assert
    expect(view).toMatchObject({ id: null, kind: 'workspace', canWrite: true, messages: [] });
    // The workspace's normal level.
    expect(view.session).toMatchObject({ model: 'sonnet', effort: 'medium' });
    expect(view.options.models.map((m) => m.id)).toEqual(['opus', 'sonnet', 'haiku']);
  });

  it("offer the models of the workspace's account, once they are known", async () => {
    // Arrange
    const { repoAccount } = await import('@platform/agents/repo-agent.js');
    await recordAgentModels('claude', repoAccount(null).account, { models: [{ value: 'opus', name: 'Opus 5.5', efforts: ['low', 'high'] }] });

    // Act
    const view = await read('/');

    // Assert
    expect(view.options.models).toEqual([{ id: 'opus', label: 'Opus 5.5', efforts: ['low', 'high'] }]);
  });

  it('say what is new until it is read, and show each person their own session', async () => {
    // Arrange
    const conversation = await openConversation(db!, REPO, { item: `${REPO}#14`, kind: 'issue', related: [] });
    await addMessage(db!, conversation, { kind: 'person', author: 'ana-dev', text: 'Hola', status: 'taken' });
    await addMessage(db!, conversation, { kind: 'ronin', sessionLogin: 'ana-dev', replyTo: 1, text: '', status: 'working' });

    // Act
    const marked = await markAsRead(conversation.id, 2);
    await updateSession(db!, conversation, 'ana-dev', { model: 'haiku', contextUsed: 64_000, contextWindow: 200_000, waiting: { text: 'Sin cuota' } });
    const during = [await read(of(14)), await read(of(14), 'luis-qa')];
    await updateMessage(db!, conversation, 2, { text: 'Listo', status: 'done' });
    const after = await read(of(14));
    await markAsRead(conversation.id, 2);
    const readAgain = await read(of(14));

    // Assert
    expect(marked.status).toBe(200);
    expect(during[0]).toMatchObject({
      unread: false,
      session: { model: 'haiku', context: { used: 64_000, window: 200_000 }, working: 2, waiting: 'Sin cuota' },
    });
    expect(during[1]).toMatchObject({ unread: true, session: { context: null, working: null, waiting: null } });
    expect([after.unread, readAgain.unread]).toEqual([true, false]);
  });

  it('give the messages before one, and refuse a reading that is not a number', async () => {
    // Act
    const { messages } = await read(`${of(12)}&before=2`);
    const bad = await markAsRead(shared.id, 'todo');

    // Assert
    expect(messages.map((m) => m.n)).toEqual([1]);
    expect(bad.status).toBe(400);
  });

  it("give ronin's cards with the messages, after the one that asked, confirmable only by who asked", async () => {
    // Arrange
    const asked = await askChatAction(db!, {
      conversationId: shared.id,
      messageN: 1,
      repo: REPO,
      item: `${REPO}#51`,
      name: 'pr.close',
      action: 'close-pr',
      input: {},
      askedBy: 'ana-dev',
    });
    await leaveCard(db!, asked.id, { title: 'Cerrar el pull request #51', button: 'Cerrar', notes: ['El issue #12 sigue abierto.'] }, null);
    await askChatAction(db!, {
      conversationId: shared.id,
      messageN: 1,
      repo: REPO,
      item: `${REPO}#51`,
      name: 'page.actions',
      action: 'page.actions',
      input: {},
      askedBy: 'ana-dev',
    });

    // Act
    const asker = await read(of(12));
    const other = await read(of(12), 'luis-dev');
    const earlier = await read(`${of(12)}&before=1`);

    // Assert
    expect(asker.actions).toEqual([
      {
        id: asked.id,
        action: 'close-pr',
        status: 'pending',
        title: 'Cerrar el pull request #51',
        button: 'Cerrar',
        notes: ['El issue #12 sigue abierto.'],
        askedBy: 'ana-dev',
        canConfirm: true,
        at: asked.createdAt,
        after: 1,
      },
    ]);
    expect(other.actions.map((a) => a.canConfirm)).toEqual([false]);
    expect(earlier.actions).toEqual([]);
  });
});
