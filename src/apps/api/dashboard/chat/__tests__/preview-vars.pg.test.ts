import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'kysely';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import type { Access } from '@domains/access/types.js';
import { addMessage, openConversation } from '@domains/chat/store.js';
import { askChatAction, getChatAction } from '@domains/chat/actions/store.js';
import { writePreview } from '@domains/previews/preview/state.js';

// The variables ronin asks for on a card of the chat (#1162), on a real
// database: the value goes from the browser to the preview's route, and is
// in clear nowhere: no table, no log, no answer of the API, no worker's
// arguments.

const REPO = 'northwind/shoppingcart';
const ITEM = `${REPO}#27`;
const VALUE = 'valor-reconocible-7f3a9';
let db: Db | null = null;
const out: string[] = [];

vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('@platform/db/db.js')>()), getDb: () => db }));
vi.mock('@platform/config/config.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('@platform/config/config.js')>();

  return { ...real, config: { ...real.config, connectionsKey: 'clave-de-prueba' } };
});
vi.mock('@platform/workers/worker-launch.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  launchWorker: (name: string, request: unknown) => {
    out.push(`worker ${name} ${JSON.stringify(request)}`);

    return 1;
  },
}));
const entry = vi.hoisted(() => ({
  productRepo: 'northwind/shoppingcart',
  productRepoPath: '/nonexistent',
  worktreeBasePath: '/nonexistent',
  worktreeBaseRef: 'origin/main',
}));
vi.mock('@platform/config/repos.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/repos.js')>()),
  loadRepos: async () => [entry],
}));
const acting = vi.hoisted(() => ({ who: new Set(['persona']), state: 'OPEN' }));
const accessOf = vi.hoisted(() => (login: string): Access => ({
  admin: false,
  repos: [{ repo: 'northwind/shoppingcart', role: 'todo', perms: { notas: true, aprobar: true, acciones: acting.who.has(login), desplegar: false } }],
}));
vi.mock('@domains/access/team.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/access/team.js')>()),
  teamAccess: async ({ login }: { login: string }) => accessOf(login),
}));
vi.mock('@apps/api/dashboard/items/service.js', () => ({
  itemContext: async (_: Access, id: string) =>
    id === 'northwind/shoppingcart#27'
      ? { entry, ref: { kind: 'pr', number: 27 }, gh: undefined, detail: { pr: { number: 27, state: acting.state, headRefName: 'ronin/27' } } }
      : null,
}));

const { takeChatAction } = await import('../actions/take.js');
const { chatRoutes } = await import('../routes.js');
const { previewVarsRoutes } = await import('@apps/api/dashboard/items/routes/preview-vars.js');
const { withActiveRepo } = await import('@platform/agents/repo-context.js');

const env = (login: string) => ({ session: { login, token: 't' }, access: accessOf(login) }) as never;
const post = (body: unknown) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

async function give(body: unknown, login = 'persona'): Promise<Response> {
  const response = await previewVarsRoutes().request(`/${encodeURIComponent(ITEM)}/preview-vars`, post(body), env(login));
  out.push(await response.clone().text());

  return response;
}

// Every row of every table, as text.
async function wholeDatabase(): Promise<string> {
  const tables = await sql<{ name: string }>`select table_name as name from information_schema.tables where table_schema = current_schema()`.execute(db!);
  const dumps = await Promise.all(tables.rows.map(({ name }) => sql<{ row: string }>`select t::text as row from ${sql.table(name)} t`.execute(db!)));

  return dumps.flatMap((dump) => dump.rows.map((r) => r.row)).join('\n');
}

describe.skipIf(!TEST_DATABASE_URL)("a preview's variables, asked for in the chat", () => {
  let drop: () => Promise<void>;

  beforeAll(async () => {
    const made = await testDb();
    db = made.db;
    drop = made.drop;
    for (const way of ['log', 'error'] as const) vi.spyOn(console, way).mockImplementation((...args: unknown[]) => void out.push(args.map(String).join(' ')));
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await drop();
  });

  beforeEach(async () => {
    out.length = 0;
    acting.state = 'OPEN';
    for (const table of ['preview_vars', 'pr_previews', 'commands'] as const) await db!.deleteFrom(table).execute();
  });

  async function asked(names: string[], by = 'persona') {
    const opened = await openConversation(db!, REPO, { item: ITEM, kind: 'change', related: [] });
    const { n } = await addMessage(db!, opened, { kind: 'person', author: by, text: 'Levántala', status: 'taken' });
    const row = await askChatAction(db!, {
      conversationId: opened.id,
      messageN: n,
      repo: REPO,
      item: ITEM,
      name: 'preview.vars',
      action: 'preview-vars',
      input: { names },
      askedBy: by,
    });
    await takeChatAction(row.id);

    return (await getChatAction(db!, row.id))!;
  }

  const confirm = (id: string) => chatRoutes().request(`/actions/${id}/confirm`, post({}), env('persona'));

  it('leaves the value in clear nowhere, from the card to the preview starting again', async () => {
    // Arrange
    await withActiveRepo(entry as never, () =>
      writePreview({ prNumber: 27, status: 'up', dir: '/w', appName: 'web', sha: 'a'.repeat(40), url: 'https://preview.example.com' }),
    );
    const card = await asked(['API_TOKEN', 'OTHER']);

    // Act
    const given = await give({ set: [{ name: 'API_TOKEN', value: VALUE }] });
    const confirmed = await confirm(card.id);
    const read = await previewVarsRoutes().request(`/${encodeURIComponent(ITEM)}/preview-vars`, {}, env('persona'));
    out.push(await confirmed.clone().text(), await read.clone().text());

    // Assert
    expect(card).toMatchObject({ status: 'pending', card: { fields: ['API_TOKEN', 'OTHER'], button: 'Guardar' } });
    expect(await given.json()).toMatchObject({ restarting: true, vars: [{ name: 'API_TOKEN', by: 'persona' }] });
    expect(await confirmed.json()).toMatchObject({ status: 'done' });
    expect(await read.json()).toMatchObject({ vars: [{ name: 'API_TOKEN' }], up: true });
    expect(out.some((line) => line.startsWith('worker domains/previews/worker') && line.includes('"action":"vars"'))).toBe(true);
    const everywhere = `${await wholeDatabase()}\n${out.join('\n')}`;
    expect(everywhere).toContain('API_TOKEN');
    expect(everywhere).not.toContain(VALUE);
  });

  it('is not done with nothing given', async () => {
    // Arrange
    const card = await asked(['API_TOKEN']);

    // Act
    const confirmed = await confirm(card.id);

    // Assert
    expect(confirmed.status).toBe(409);
    expect((await getChatAction(db!, card.id))!.status).toBe('pending');
  });

  it('refuses a name of ronin’s, a closed pull request and who may not act', async () => {
    // Act
    const reserved = await asked(['DOCKER_HOST']);
    const notAllowed = await asked(['API_TOKEN'], 'otra');
    const given = await give({ set: [{ name: 'API_TOKEN', value: VALUE }] }, 'otra');
    acting.state = 'MERGED';
    const closed = await give({ set: [{ name: 'API_TOKEN', value: VALUE }] });

    // Assert
    expect([reserved.status, notAllowed.status]).toEqual(['refused', 'refused']);
    expect([given.status, closed.status]).toEqual([403, 409]);
    expect(await db!.selectFrom('preview_vars').selectAll().execute()).toEqual([]);
  });

  it('does not start the preview again when it is brought up right after', async () => {
    // Act
    const given = await give({ set: [{ name: 'API_TOKEN', value: VALUE }], restart: false });

    // Assert
    expect(await given.json()).toMatchObject({ restarting: false });
    expect(out.filter((line) => line.startsWith('worker'))).toEqual([]);
  });
});
