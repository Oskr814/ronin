import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import type { Access, WorkspaceScope } from '@domains/access/types.js';
import type { ChatView } from '../types.js';

// The skills with «/», Compactar and Limpiar from the dashboard (#1079), on
// a real database. The repo northwind/shoppingcart runs on Claude, which
// compacts; contoso/contoso, on Codex, which doesn't.

const REPO = 'northwind/shoppingcart';
const OTHER = 'contoso/contoso';
const launched: Array<{ conversation: string; login: string }> = [];
let db: Db | null = null;

vi.mock('@platform/db/db.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/db/db.js')>()),
  getDb: () => db,
}));
vi.mock('@platform/config/repos.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/repos.js')>()),
  loadRepos: async () => [{ productRepo: REPO }, { productRepo: OTHER, codex: { account: 'equipo', home: '/codex/equipo' } }],
}));
vi.mock('@platform/workers/worker-launch.js', () => ({ launchWorker: (_name: string, request: never) => launched.push(request) }));
// Issue 12 has the open PR 51; issue 13 has none.
vi.mock('@apps/api/dashboard/items/service.js', () => ({
  itemRef: async (_access: Access, id: string) => {
    const match = /^northwind\/shoppingcart#(\d+)$/.exec(id);
    if (!match) return null;
    const number = Number(match[1]);
    const ref = number > 50 ? { kind: 'pr', number } : { kind: 'issue', number };

    return {
      entry: { productRepo: REPO },
      ref,
      gh: { issues: [], prs: [{ number: 51, headRefName: 'arregla-el-carrito' }], prIssue: { 51: 12 } },
      changedSince: 0,
    };
  },
}));

const { chatRoutes } = await import('../routes.js');

const access: Access = {
  admin: false,
  repos: [REPO, OTHER].map((repo) => ({ repo, role: 'todo', perms: { notas: true, aprobar: true, acciones: true, desplegar: false } })),
};
const scope: WorkspaceScope = { current: 'tienda', list: [] };
const call = (path: string, init?: RequestInit, login = 'ana-dev') =>
  chatRoutes().request(path, init, { session: { login, token: 't' }, access, scope } as never);

let sent = 0;
const send = (fields: Record<string, string>) => {
  const form = new FormData();
  for (const [key, value] of Object.entries({ clientId: `m${++sent}`, text: 'Hola', mode: 'ask', refs: '[]', pageUrl: '/', ...fields }))
    form.append(key, value);

  return call('/messages', { method: 'POST', body: form });
};
const item = (n: number) => `${REPO}#${n}`;
const read = async (query: string) => (await (await call(`/?${query}`)).json()) as ChatView;
const ask = (id: string, what: 'compact' | 'fresh', login?: string) =>
  call(`/${id}/${what}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }, login);
const errorOf = async (res: Response) => [res.status, ((await res.json()) as { error: string }).error];
const names = (view: ChatView) => view.options.skills.map((s) => s.name);

describe.skipIf(!TEST_DATABASE_URL)("the chat's skills and what a person asks of their session", () => {
  let drop: () => Promise<void>;

  beforeAll(async () => {
    const made = await testDb();
    db = made.db;
    drop = made.drop;
    await db
      .insertInto('workspaces')
      .values({ slug: 'tienda', name: 'Tienda', issues_connection_id: null, code_connection_id: null, issues_scope: '{}', default_agent_connection_id: null })
      .execute();
  });

  afterAll(async () => {
    await drop();
  });

  beforeEach(async () => {
    launched.length = 0;
    await db!.deleteFrom('conversations').execute();
  });

  it("offers the skills of where the conversation is, and Compactar and Limpiar where they're there", async () => {
    // Act
    const [change, issue] = [await read(`item=${encodeURIComponent(item(12))}`), await read(`item=${encodeURIComponent(item(13))}`)];

    // Assert
    expect(names(change)).toEqual(['review-pr', 'present-pr', 'fix-findings', 'fix-ci']);
    expect(change.options.skills.find((s) => s.name === 'fix-ci')?.changes).toBe(true);
    expect(names(issue)).toEqual(['plan-slices', 'spike']);
    expect(change.options.context).toEqual({ compact: true, clear: true });
  });

  it('writes the skill a message asks for, and refuses one that is not there or needs Cambiar', async () => {
    // Act
    const asked = await send({ item: item(12), skill: 'review-pr', text: 'mira el carrito' });
    const elsewhere = await send({ item: item(12), skill: 'plan-slices' });
    const changes = await send({ item: item(12), skill: 'fix-ci', text: '' });

    // Assert
    expect(asked.status).toBe(201);
    const view = await read(`item=${encodeURIComponent(item(12))}`);
    expect(view.messages).toHaveLength(1);
    expect(view.messages[0]).toMatchObject({ skill: 'review-pr', text: '/review-pr mira el carrito' });
    expect(await errorOf(elsewhere)).toEqual([400, 'Esa skill no está disponible en esta conversación.']);
    expect(await errorOf(changes)).toEqual([409, '/fix-ci cambia la rama: elige Cambiar para usarla.']);
  });

  it("queues Compactar for the person's session, which only they see, once it has a context", async () => {
    // Arrange
    const { conversation } = (await (await send({ item: item(12) })).json()) as { conversation: string };
    const early = await ask(conversation, 'compact');
    await db!.updateTable('conversation_sessions').set({ agent_session: 'session-1', status: 'idle' }).execute();
    launched.length = 0;

    // Act
    const res = await ask(conversation, 'compact');

    // Assert
    expect(await errorOf(early)).toEqual([409, 'No hay nada que compactar: ronin todavía no tiene contexto en esta sesión.']);
    expect(res.status).toBe(202);
    expect(launched).toMatchObject([{ conversation, login: 'ana-dev' }]);
    const queued = await db!.selectFrom('conversation_messages').select(['skill', 'status', 'visible_to']).where('skill', '=', 'compact').execute();
    expect(queued).toEqual([{ skill: 'compact', status: 'queued', visible_to: 'ana-dev' }]);
    expect((await read(`conversation=${conversation}`)).messages.map((m) => m.text)).toEqual(['Hola']);
  });

  it("refuses Limpiar in a workspace's conversation, and Compactar where the agent can't", async () => {
    // Arrange
    const { conversation } = (await (await send({ pageUrl: `/${OTHER}/issues` })).json()) as { conversation: string };
    await db!.updateTable('conversation_sessions').set({ agent_session: 'session-1' }).execute();

    // Act
    const [clear, compact] = [await ask(conversation, 'fresh'), await ask(conversation, 'compact')];

    // Assert
    expect((await read(`conversation=${conversation}`)).options.context).toEqual({ compact: false, clear: false });
    expect(await errorOf(clear)).toEqual([
      409,
      'Solo se limpia el contexto en la conversación de un issue o de un cambio: aquí, empieza una conversación nueva.',
    ]);
    expect(await errorOf(compact)).toEqual([409, 'El agente de este repositorio no compacta su contexto.']);
  });

  it("queues Limpiar in an item's conversation, and nobody else's is there for it", async () => {
    // Arrange
    const { conversation } = (await (await send({ item: item(13) })).json()) as { conversation: string };

    // Act
    const [mine, unknown] = [await ask(conversation, 'fresh'), await ask('00000000-0000-0000-0000-000000000000', 'fresh')];

    // Assert
    expect(mine.status).toBe(202);
    expect(unknown.status).toBe(404);
  });
});
