import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '@platform/config/config.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import type { Access } from '@domains/access/types.js';
import type { ChatPartRead, ChatView } from '../types.js';

// One chat for a spec and its parts (#1209), on a real database: spec #214
// with three parts. The first is merged (#215, its change #218), the second
// has its change open (#216, #222), the third waits (#217).

const REPO = 'northwind/shoppingcart';
let db: Db | null = null;
const launched: Array<{ conversation: string; branch: string | null }> = [];

vi.mock('@platform/db/db.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/db/db.js')>()),
  getDb: () => db,
}));
vi.mock('@platform/config/repos.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/repos.js')>()),
  loadRepos: async () => [{ productRepo: REPO }],
}));
vi.mock('@platform/workers/worker-launch.js', () => ({ launchWorker: (_name: string, request: never) => launched.push(request) }));
vi.mock('@domains/access/team.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/access/team.js')>()),
  teamAccess: async () => access,
}));
vi.mock('@apps/api/dashboard/items/service.js', () => ({
  itemContext: async () => null,
  itemRef: async (_access: Access, id: string) => {
    const number = Number(/#(\d+)$/.exec(id)?.[1]);
    if (!number) return null;
    const ref = [218, 222].includes(number) ? { kind: 'pr', number } : { kind: 'issue', number };
    const slice = (index: number, issue: number, prNumber: number | null, checked = false) => ({
      index,
      title: `Parte ${index + 1}`,
      checked,
      prNumber,
      issue: { id: `${REPO}#${issue}`, key: `${REPO}#${issue}`, url: '', tracker: { connectionId: '1', kind: 'work', id: `${REPO}#${issue}` } },
    });
    const issues = [
      {
        id: `${REPO}#214`,
        key: `${REPO}#214`,
        number: 214,
        title: 'Historial de pedidos',
        url: '',
        status: 'in-progress',
        slices: [slice(0, 215, 218, true), slice(1, 216, 222), slice(2, 217, null)],
      },
    ];

    return { entry: { productRepo: REPO }, ref, gh: { issues, prs: [{ number: 222, headRefName: 'ronin/214/slice-2' }], prIssue: {} }, changedSince: 0 };
  },
}));

const { chatRoutes } = await import('../routes.js');
const { takeChatAction } = await import('../actions/take.js');
const { confirmChatAction } = await import('../actions/confirm.js');
const { chatActionView } = await import('../actions/view.js');
const { askChatAction } = await import('@domains/chat/actions/store.js');

const access: Access = { admin: false, repos: [{ repo: REPO, role: 'todo', perms: { notas: true, aprobar: true, acciones: true, desplegar: false } }] };
const item = (n: number) => `${REPO}#${n}`;
const call = (path: string, init?: RequestInit, login = 'ana-dev') =>
  chatRoutes().request(path, init, { session: { login, token: 't' }, access, scope: { current: 'tienda', list: [] } } as never);
const read = async (n: number, more = '', login?: string) =>
  (await (await call(`/?item=${encodeURIComponent(item(n))}${more}`, undefined, login)).json()) as ChatView;
const readPart = async (n: number, part: string) => (await (await call(`/part?item=${encodeURIComponent(item(n))}&part=${part}`)).json()) as ChatPartRead;

let sent = 0;
const send = async (n: number, text: string, login?: string) => {
  const form = new FormData();
  for (const [key, value] of Object.entries({ clientId: `m${++sent}`, text, mode: 'ask', refs: '[]', pageUrl: '/', item: item(n) })) form.append(key, value);
  const res = await call('/messages', { method: 'POST', body: form }, login);

  return (await res.json()) as { conversation: string; n: number };
};
const texts = (view: Pick<ChatView, 'messages'>) => view.messages.map((m) => m.text);

describe.skipIf(!TEST_DATABASE_URL)("a spec's chat", () => {
  const root = mkdtempSync(join(tmpdir(), 'ronin-chat-thread-'));
  const mutable = config as { chatAttachmentsDir: string };
  const before = config.chatAttachmentsDir;
  let drop: () => Promise<void>;
  let work: string;

  beforeAll(async () => {
    mutable.chatAttachmentsDir = root;
    const made = await testDb();
    db = made.db;
    drop = made.drop;
    const connection = (
      await db
        .insertInto('connections')
        .values({ integration: 'github', name: 'github', roles: ['issues', 'code'], actor_profile: 'service_account', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const workspace = (
      await db
        .insertInto('workspaces')
        .values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}', issues_connection_id: connection, code_connection_id: connection })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const project = (await db.insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).returning('id').executeTakeFirstOrThrow())
      .id;
    const ref = (entity_type: 'work' | 'task' | 'change', entity_id: string, n: number) =>
      db!
        .insertInto('external_refs')
        .values({ entity_type, entity_id, connection_id: connection, kind: entity_type === 'change' ? 'change' : 'work', external_id: item(n), url: null })
        .execute();
    work = (
      await db
        .insertInto('works')
        .values({
          workspace_id: workspace,
          project_id: project,
          key: item(214),
          title: 'Historial de pedidos',
          origin: 'assigned',
          state: 'in_progress',
          options: '{}',
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await ref('work', work, 214);
    const parts = [
      { title: 'Lista de pedidos', issue: 215, pr: 218, state: 'merged', change: 'merged' },
      { title: 'Filtros', issue: 216, pr: 222, state: 'in_review', change: 'open' },
      { title: 'Repetir un pedido', issue: 217, pr: null, state: 'pending', change: null },
    ] as const;
    for (const [i, p] of parts.entries()) {
      const change = p.pr
        ? (
            await db
              .insertInto('changes')
              .values({ project_id: project, work_id: work, branch: `ronin/214/slice-${i + 1}`, state: p.change })
              .returning('id')
              .executeTakeFirstOrThrow()
          ).id
        : null;
      if (change) await ref('change', change, p.pr!);
      const task = await db
        .insertInto('tasks')
        .values({ work_id: work, position: i + 1, title: p.title, state: p.state, change_id: change })
        .returning('id')
        .executeTakeFirstOrThrow();
      await ref('task', task.id, p.issue);
    }
  });

  afterAll(async () => {
    mutable.chatAttachmentsDir = before;
    if (existsSync(root)) rmSync(root, { recursive: true, force: true });
    await drop();
  });

  beforeEach(async () => {
    launched.length = 0;
    await db!.deleteFrom('conversations').execute();
    await db!.updateTable('works').set({ state: 'in_progress' }).execute();
  });

  it('has the same frame from any of its pages, and each lists only what was said in its part', async () => {
    // Arrange
    await send(222, 'El rango incluye el último día');

    // Act
    const views = await Promise.all([214, 215, 218, 216, 222, 217].map((n) => read(n)));

    // Assert
    expect(views.map(texts)).toEqual([[], [], [], ['El rango incluye el último día'], ['El rango incluye el último día'], []]);
    expect(views[5]!.thread!.parts[2]!.messages).toBe(1);
    expect(views.map((v) => v.thread!.here)).toEqual(['spec', '1', '1', '2', '2', '3']);
    expect(views[0]!.thread).toMatchObject({ item: item(214), title: 'Historial de pedidos', total: 3, current: '2' });
    expect(views[0]!.thread!.parts.map((p) => [p.name, p.says, p.closed, p.page])).toEqual([
      ['Spec', 'aprobado', true, item(214)],
      ['Parte 1', 'mergeada', true, item(215)],
      ['Parte 2', 'en curso', false, item(216)],
      ['Parte 3', 'espera la parte 2', false, item(217)],
    ]);
    expect(views.map((v) => v.branch)).toEqual([null, null, null, 'ronin/214/slice-2', 'ronin/214/slice-2', null]);
  });

  it('folds what was said before a part closed, and lists what is asked there later only on its page', async () => {
    // Arrange: a conversation of the first part from before it merged, and nobody noted that it closed.
    const { conversation } = await send(215, 'Muestra 20 pedidos por página');
    await db!.updateTable('conversations').set({ closed_at: null, closed_n: null }).execute();
    await send(216, 'Agrega un filtro');

    // Act
    const folded = await read(216);
    await send(218, '¿Y los cancelados?');
    const asked = await read(215);
    const elsewhere = await read(216);
    const unfolded = await readPart(216, '1');

    // Assert
    expect(texts(folded)).toEqual(['Agrega un filtro']);
    expect(folded.thread!.parts[1]!.messages).toBe(1);
    expect(asked.messages.map((m) => [m.text, m.part])).toEqual([['¿Y los cancelados?', '1']]);
    expect(asked.messages[0]!.id).toBe(`${conversation}:2`);
    expect(texts(elsewhere)).toEqual(['Agrega un filtro']);
    expect(elsewhere.thread!.parts[1]!.messages).toBe(2);
    expect(texts(unfolded)).toEqual(['Muestra 20 pedidos por página', '¿Y los cancelados?']);
  });

  it('unfolds what was said in a part that goes on from the page of another', async () => {
    // Arrange
    await send(217, 'Que respete el stock');

    // Act
    const [elsewhere, unfolded, own] = [await read(216), await readPart(216, '3'), await call(`/part?item=${encodeURIComponent(item(217))}&part=3`)];

    // Assert
    expect(texts(elsewhere)).toEqual([]);
    expect(elsewhere.thread!.parts[3]!.messages).toBe(1);
    expect([unfolded.summary, texts(unfolded)]).toEqual([null, ['Que respete el stock']]);
    expect(own.status).toBe(404);
  });

  it('reads the earlier messages by the first one shown', async () => {
    // Arrange
    for (let i = 1; i <= 60; i++) await send(216, `Mensaje ${i}`);

    // Act
    const last = await read(216);
    const earlier = await read(216, `&before=${last.messages[0]!.id}`);

    // Assert
    expect([last.messages.length, last.more, earlier.more]).toEqual([50, true, false]);
    expect([...texts(earlier), ...texts(last)]).toEqual(Array.from({ length: 60 }, (_, i) => `Mensaje ${i + 1}`));
  });

  it('is unread only on the page of the part where it was said', async () => {
    // Arrange
    await send(215, '¿Y los cancelados?', 'luis-qa');

    // Act
    const unread = await Promise.all([215, 216].map(async (n) => (await read(n)).unread));

    // Assert
    expect(unread).toEqual([true, false]);
  });

  it('is read once its own is, and the choices of a session go to all', async () => {
    // Arrange
    const a = await send(216, 'Uno', 'luis-qa');
    const b = await send(217, 'Dos', 'luis-qa');
    const json = (body: unknown, method = 'POST') => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

    // Act
    const unread = (await read(216)).unread;
    await call(`/${a.conversation}/read`, json({ n: a.n }));
    const after = (await read(216)).unread;
    await call('/session', json({ item: item(216), mode: 'ask' }, 'PATCH'));

    // Assert
    expect([unread, after]).toEqual([true, false]);
    const modes = await db!.selectFrom('conversation_sessions').select(['conversation_id', 'mode']).where('login', '=', 'ana-dev').execute();
    expect(new Map(modes.map((m) => [m.conversation_id, m.mode]))).toEqual(
      new Map([
        [a.conversation, 'ask'],
        [b.conversation, 'ask'],
      ]),
    );
  });

  it('offers a change to the part in progress only from a closed one, and asks for it there at once, keeping its card', async () => {
    // Arrange
    const asked = await send(215, 'Agrega el total de cada pedido');
    await send(216, 'Otra cosa');
    await send(217, 'Que respete el stock');
    const rows = await db!.selectFrom('conversation_messages').select(['text', 'offered']).execute();
    const offers = new Map(rows.map((r) => [r.text, (r.offered as Array<{ action: string; item: string }> | null)?.filter((o) => o.action === 'part-change')]));
    const person = { session: { login: 'ana-dev', token: '' }, access };
    const card = await askChatAction(db!, {
      conversationId: asked.conversation,
      messageN: asked.n,
      repo: REPO,
      item: item(215),
      name: 'part.change',
      action: 'part-change',
      input: { text: 'Agrega el total de cada pedido', why: 'Toca la misma lista que los filtros.' },
      askedBy: 'ana-dev',
    });

    const before = [texts(await read(215)), texts(await read(216))];

    // Act
    const done = await takeChatAction(card.id);
    const again = await confirmChatAction(person, card.id);
    const view = await read(216);
    const from = await read(215);

    // Assert
    expect(Object.fromEntries(offers)).toEqual({
      'Agrega el total de cada pedido': [{ action: 'part-change', item: item(215) }],
      'Otra cosa': [],
      'Que respete el stock': [],
    });
    expect(done).toMatchObject({ status: 'done', decidedBy: 'ana-dev', card: { title: 'Cambio en la parte 2', button: 'Hacerlo en la parte 2' } });
    expect(before).toEqual([['Agrega el total de cada pedido'], ['Otra cosa']]);
    expect(chatActionView(done!, 'ana-dev')).toMatchObject({ status: 'done', outcome: 'Pedido en la parte 2' });
    expect(again.status).toBe(409);
    expect(view.messages.at(-1)).toMatchObject({ text: 'Agrega el total de cada pedido', part: '2', mode: 'change', login: 'ana-dev' });
    expect([view.messages.length, view.actions]).toEqual([2, []]);
    expect(from.actions).toMatchObject([{ id: card.id, conversation: asked.conversation, after: asked.n }]);
  });

  it('is still one once the spec is done', async () => {
    // Arrange
    await send(216, 'Agrega un filtro');
    await db!.updateTable('works').set({ state: 'done' }).execute();

    // Act
    const view = await read(215);

    // Assert
    expect(view.thread).toMatchObject({ title: 'Historial de pedidos', here: '1' });
    expect(view.thread!.parts[2]!.messages).toBe(1);
  });
});
