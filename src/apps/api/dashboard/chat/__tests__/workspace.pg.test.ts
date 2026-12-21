import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import { DomainError } from '@platform/errors.js';
import { CHAT_ACTION_OF, type ChatActionName } from '@platform/actions/catalog/chat.js';
import type { Access } from '@domains/access/types.js';
import { addMessage, startConversation } from '@domains/chat/store.js';
import { askChatAction, getChatAction, type ChatAction } from '@domains/chat/actions/store.js';

// The workspace's chat (#1083), on a real database: issues start there on
// one card, created as Nuevo issue does in the person's name, with the spec
// ronin interviewed for; and what needs someone, only of what they see.

const SHOP = 'northwind/shoppingcart';
const ADMIN = 'northwind/backoffice';
const OTHER = 'contoso/contoso';
let db: Db | null = null;

vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('@platform/db/db.js')>()), getDb: () => db }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/config/repos.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/repos.js')>()),
  loadRepos: async () => [{ productRepo: 'northwind/shoppingcart' }, { productRepo: 'northwind/backoffice' }, { productRepo: 'contoso/contoso' }],
}));
const mode = vi.hoisted(() => ({ takes: 'assigned' }));
vi.mock('@platform/config/reach.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/reach.js')>()),
  install: () => ({ takes: mode.takes }),
}));
const manifest = vi.hoisted(() => ({ repoApps: vi.fn(async () => ['web']) }));
vi.mock('@domains/runtime/manifest.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/runtime/manifest.js')>()),
  repoApps: manifest.repoApps,
}));
// A tracker with types (#1260), when a test puts one: JIRA's, with its default.
const tracker = vi.hoisted(() => ({ types: null as Array<{ id: string; name: string; default: boolean }> | null }));
vi.mock('@domains/model/tracker-work.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/model/tracker-work.js')>()),
  otherTracker: async () => (tracker.types ? { issues: { workTypes: async () => tracker.types } } : null),
}));

// Acciones in the shop; the backoffice, only seen; the other workspace's, everything.
const accessOf = vi.hoisted(() => (): Access => ({
  admin: false,
  repos: [
    { repo: 'northwind/shoppingcart', role: 'todo', perms: { notas: true, aprobar: true, acciones: true, desplegar: false } },
    { repo: 'northwind/backoffice', role: 'todo', perms: { notas: false, aprobar: false, acciones: false, desplegar: false } },
    { repo: 'contoso/contoso', role: 'todo', perms: { notas: true, aprobar: true, acciones: true, desplegar: false } },
  ],
}));
vi.mock('@domains/access/team.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/access/team.js')>()),
  teamAccess: async () => accessOf(),
}));
const blocked = (repo: string, number: number) => ({
  id: `${repo}#${number}`,
  repo,
  number,
  kind: 'issue',
  title: `Trabado ${number}`,
  status: 'blocked',
  block: { reason: 'Falta saber el redondeo.', url: '', at: '2026-12-17T10:00:00Z' },
});
// An item's page, for the issue asked from its chat (#1086): pull request #27 of the shop.
const pages = vi.hoisted(() => ({
  itemContext: async (_access: unknown, id: string) =>
    id === 'northwind/shoppingcart#27' ? { entry: { productRepo: 'northwind/shoppingcart' }, ref: { kind: 'pr', number: 27 } } : null,
}));
vi.mock('@apps/api/dashboard/items/service.js', () => ({
  itemContext: pages.itemContext,
  filesContext: async () => null,
  offeredTo: async () => ({ actions: [], why: () => 'No.' }),
  snapshot: async () => ({
    items: [blocked('northwind/shoppingcart', 7), blocked('northwind/backoffice', 8), blocked('contoso/contoso', 9)],
    previews: [],
  }),
}));
const made = vi.hoisted(() => ({
  createIssueFor: vi.fn(async (_s: unknown, entry: { productRepo: string }, raw: { title: string; after: string }, _wake?: unknown, _since?: Date) => ({
    id: `${entry.productRepo}#${40 + made.createIssueFor.mock.calls.length}`,
    number: 40 + made.createIssueFor.mock.calls.length,
    url: 'https://github.com/x',
    after: raw.after,
  })),
}));
vi.mock('@apps/api/dashboard/items/create-issue.js', () => made);
const spec = vi.hoisted(() => ({ askSpec: vi.fn(async () => ({ id: 's1' })) }));
vi.mock('@apps/api/dashboard/spec/ask.js', () => spec);

const { takeChatAction } = await import('../actions/take.js');
const { chatRoutes } = await import('../routes.js');
const { workspaceItem, workspaceOffered } = await import('../workspace.js');

describe.skipIf(!TEST_DATABASE_URL)("the workspace's chat", () => {
  let drop: () => Promise<void>;
  let workspace = '';
  let conversation = '';
  let message = 0;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
    workspace = (await db!.insertInto('workspaces').values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow())
      .id;
    const other = (await db!.insertInto('workspaces').values({ slug: 'otro', name: 'Otro', issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow()).id;
    await db!
      .insertInto('projects')
      .values([
        { workspace_id: workspace, repo: SHOP, config: '{}' },
        { workspace_id: workspace, repo: ADMIN, config: '{}' },
        { workspace_id: other, repo: OTHER, config: '{}' },
      ])
      .execute();
  });

  afterAll(async () => {
    await drop();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    tracker.types = null;
    mode.takes = 'assigned';
    const opened = await startConversation(db!, { workspaceId: workspace, owner: 'persona', repo: SHOP, text: 'Ideas para el envío' });
    conversation = opened.id;
    message = (await addMessage(db!, opened, { kind: 'person', author: 'persona', text: 'Ábrelos', status: 'taken' })).n;
  });

  async function asked(name: ChatActionName, input: Record<string, unknown> = {}, on: { item?: string; repo?: string } = {}): Promise<ChatAction> {
    const action = CHAT_ACTION_OF[name]!.action;
    const row = await askChatAction(db!, {
      conversationId: conversation,
      messageN: message,
      repo: on.repo ?? SHOP,
      item: on.item ?? workspaceItem(workspace),
      name,
      action,
      input,
      askedBy: 'persona',
    });
    await takeChatAction(row.id);

    return (await getChatAction(db!, row.id))!;
  }

  async function answer(id: string, what: 'confirm' | 'retry') {
    const res = await chatRoutes().request(`/actions/${id}/${what}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }, {
      session: { login: 'persona', token: 't' },
      access: accessOf(),
    } as never);

    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }

  const confirm = (id: string) => answer(id, 'confirm');
  const retry = (id: string) => answer(id, 'retry');
  // The tracker's key of the card's issue at `index`: the first card's, on every retry.
  const keyOf = (card: string, index: number) => `chat-${card}-${index}`;

  const issue = (title: string, more: Record<string, unknown> = {}) => ({ title, body: `Contexto de ${title.toLowerCase()}.`, ...more });

  it('offers what Hoy offers there: Nuevo issue, reading what needs someone, and delegating an issue that exists', async () => {
    // Act
    const offered = await workspaceOffered(db!, workspace, accessOf());

    // Assert
    expect(offered).toEqual([
      { action: 'new-issue', item: `workspace:${workspace}` },
      { action: 'attention', item: `workspace:${workspace}` },
      { action: 'assign', item: `workspace:${workspace}` },
    ]);
  });

  it('leaves the issues on one card, whole, in the only repo where the person may create', async () => {
    // Act
    const row = await asked('issues.create', { issues: [issue('Envío gratis'), issue('Envío por zona'), issue('Retiro en tienda')] });

    // Assert
    expect(row.status).toBe('pending');
    expect(row.card).toMatchObject({ title: 'Crear 3 issues', button: 'Crear', notes: ['Se crean a tu nombre.'] });
    expect(row.card?.text?.value).toContain('**1. Envío gratis**');
    expect(row.card?.text?.value).toContain('Contexto de retiro en tienda.');
    expect(made.createIssueFor).not.toHaveBeenCalled();
  });

  it.each([
    [ADMIN, `En ${ADMIN} no se crean issues desde aquí: uno de ${SHOP}.`],
    [OTHER, `En ${OTHER} no se crean issues desde aquí: uno de ${SHOP}.`],
  ])('refuses an issue in %s', async (repo, why) => {
    // Act
    const row = await asked('issues.create', { issues: [issue('Envío gratis', { repo })] });

    // Assert
    expect(row).toMatchObject({ status: 'refused', error: why });
  });

  it('creates them on confirming, in the person’s name, starts the spec ronin interviewed for, and links each one', async () => {
    // Arrange
    const row = await asked('issues.create', {
      issues: [issue('Envío gratis'), issue('Tarifas por zona', { spec: true, start: 'Cada zona con su tarifa, editable.' })],
    });

    // Act
    const confirmed = await confirm(row.id);

    // Assert
    expect(confirmed).toMatchObject({
      status: 200,
      body: {
        status: 'done',
        outcome: 'Hecho.',
        links: [
          { id: `${SHOP}#41`, label: 'Seguir en #41 →' },
          { id: `${SHOP}#42`, label: 'Seguir en #42 →' },
        ],
      },
    });
    expect(made.createIssueFor.mock.calls.map(([session, entry, raw]) => [(session as { login: string }).login, entry.productRepo, raw])).toEqual([
      ['persona', SHOP, { title: 'Envío gratis', body: 'Contexto de envío gratis.', after: 'none', key: keyOf(row.id, 0) }],
      ['persona', SHOP, { title: 'Tarifas por zona', body: 'Contexto de tarifas por zona.', after: 'spec', app: 'web', key: keyOf(row.id, 1) }],
    ]);
    expect(spec.askSpec).toHaveBeenCalledExactlyOnceWith(db, expect.objectContaining({ login: 'persona' }), {
      item: `${SHOP}#42`,
      text: 'Cada zona con su tarifa, editable.',
      app: 'web',
    });
  });

  it('asks for the spike of the one created with it, with what to look into, and says so on the card (#1146)', async () => {
    // Arrange
    const row = await asked('issues.create', {
      issues: [issue('Envío gratis'), issue('Retiro en tienda', { spike: true, start: 'Los horarios de cada tienda.' })],
    });

    // Act
    const confirmed = await confirm(row.id);

    // Assert
    expect(row.card?.notes).toEqual([
      'Se crean a tu nombre.',
      'Al crear «Retiro en tienda», ronin lo investiga en web en solo lectura y agrega una sección de contexto al issue.',
    ]);
    expect(confirmed.body).toMatchObject({ status: 'done' });
    expect(made.createIssueFor.mock.calls.map(([, , raw]) => raw)).toEqual([
      { title: 'Envío gratis', body: 'Contexto de envío gratis.', after: 'none', key: keyOf(row.id, 0) },
      {
        title: 'Retiro en tienda',
        body: 'Contexto de retiro en tienda.',
        after: 'spike',
        key: keyOf(row.id, 1),
        app: 'web',
        instruction: 'Los horarios de cada tienda.',
      },
    ]);
    expect(spec.askSpec).not.toHaveBeenCalled();
  });

  it.each([
    ['with a spec too', () => {}, { spec: true }, '«Envío gratis»: se pide un spec o un spike, no los dos.'],
    [
      'in personal mode',
      () => (mode.takes = 'delegated'),
      {},
      '«Envío gratis»: En modo personal, /spike no se pide al crear el issue: créalo y pide el spike desde Acciones del issue.',
    ],
    [
      'with the issues in another tracker',
      () => (tracker.types = []),
      {},
      '«Envío gratis»: Los issues de este workspace están en otro tracker y no admiten /spike: se puede pedir un /spec o delegarlo a ronin.',
    ],
  ])('refuses a spike %s, as Nuevo issue does', async (_case, arrange, more, why) => {
    // Arrange
    arrange();

    // Act
    const row = await asked('issues.create', { issues: [issue('Envío gratis', { spike: true, ...more })] });

    // Assert
    expect(row).toMatchObject({ status: 'refused', error: why });
  });

  describe('in a tracker with types (#1260)', () => {
    const TYPES = [
      { id: '10001', name: 'Tarea', default: true },
      { id: '10002', name: 'Historia', default: false },
      { id: '10003', name: 'Error', default: false },
      { id: '10004', name: 'Deuda técnica', default: false },
    ];

    beforeEach(() => {
      tracker.types = TYPES;
    });

    it('creates it as the type the person said, matched by its name, and shows each one’s on the card', async () => {
      // Arrange
      const row = await asked('issues.create', {
        issues: [issue('Envío gratis', { type: 'historia' }), issue('Limpiar tarifas', { type: 'DEUDA TECNICA' }), issue('Retiro')],
      });

      // Act
      const confirmed = await confirm(row.id);

      // Assert
      expect(row.card?.text?.value).toContain('**1. Envío gratis** · Historia');
      expect(row.card?.text?.value).toContain('**2. Limpiar tarifas** · Deuda técnica');
      expect(row.card?.text?.value).toContain('**3. Retiro** · Tarea');
      expect(confirmed.status).toBe(200);
      expect(made.createIssueFor.mock.calls.map(([, , raw]) => (raw as { type?: string }).type)).toEqual(['10002', '10004', undefined]);
    });

    it('refuses a type the tracker doesn’t have, saying which there are', async () => {
      // Act
      const row = await asked('issues.create', { issues: [issue('Envío gratis', { type: 'épica' })] });

      // Assert
      expect(row).toMatchObject({ status: 'refused', error: '«Envío gratis»: no hay un tipo «épica»; los que hay: Tarea, Historia, Error, Deuda técnica.' });
    });

    it('refuses a type where issues have none', async () => {
      // Arrange
      tracker.types = null;

      // Act
      const row = await asked('issues.create', { issues: [issue('Envío gratis', { type: 'historia' })] });

      // Assert
      expect(row).toMatchObject({ status: 'refused', error: `«Envío gratis»: en ${SHOP} los issues no tienen tipo; pídelo sin \`type\`.` });
    });
  });

  it('starts a spec without an app in a repo with no manifest yet', async () => {
    // Arrange
    manifest.repoApps.mockResolvedValue([]);
    const row = await asked('issues.create', { issues: [{ ...issue('Tarifas por zona'), spec: true, app: 'inventada' }] });

    // Act
    const confirmed = await confirm(row.id);
    manifest.repoApps.mockResolvedValue(['web']);

    // Assert
    expect(confirmed.body).toMatchObject({ status: 'done' });
    expect(made.createIssueFor.mock.calls[0]![2]).not.toHaveProperty('app');
    expect(spec.askSpec).toHaveBeenCalledExactlyOnceWith(db, expect.objectContaining({ login: 'persona' }), { item: `${SHOP}#41`, app: null });
  });

  it('fails keeping the ones made when one fails, and says which', async () => {
    // Arrange
    const row = await asked('issues.create', { issues: [issue('Envío gratis'), issue('Retiro en tienda')] });
    made.createIssueFor.mockImplementationOnce(made.createIssueFor.getMockImplementation()!).mockRejectedValueOnce(new DomainError('GitHub no responde.'));

    // Act
    const confirmed = await confirm(row.id);

    // Assert
    expect(confirmed.body).toMatchObject({
      status: 'failed',
      outcome: 'No se pudo crear «Retiro en tienda»: GitHub no responde.',
      links: [{ id: `${SHOP}#41`, label: 'Seguir en #41 →' }],
    });
  });

  it('retries only what is left after a partial failure, with the same keys (#959)', async () => {
    // Arrange
    const row = await asked('issues.create', { issues: [issue('Envío gratis'), issue('Retiro en tienda')] });
    made.createIssueFor.mockImplementationOnce(made.createIssueFor.getMockImplementation()!).mockRejectedValueOnce(new DomainError('GitHub no responde.'));
    await confirm(row.id);

    // Act
    const again = await retry(row.id);
    const confirmed = await confirm(again.body.id as string);

    // Assert
    expect(again.body).toMatchObject({ status: 'pending', title: 'Crear el issue' });
    expect(again.body.notes).toContain('Ya se crearon: #41 «Envío gratis». No se crean otra vez.');
    expect(again.body.text).toMatchObject({ value: expect.not.stringContaining('Envío gratis') });
    expect(made.createIssueFor.mock.calls.map(([, , raw]) => (raw as { title: string }).title)).toEqual([
      'Envío gratis',
      'Retiro en tienda',
      'Retiro en tienda',
    ]);
    expect(made.createIssueFor.mock.calls[2]![2]).toMatchObject({ key: keyOf(row.id, 1) });
    expect(made.createIssueFor.mock.calls[2]![4]).toEqual(new Date(row.createdAt));
    expect(confirmed.body).toMatchObject({
      status: 'done',
      links: [
        { id: `${SHOP}#41`, label: 'Seguir en #41 →' },
        { id: `${SHOP}#43`, label: 'Seguir en #43 →' },
      ],
    });
  });

  it('retries a failure that came after making the issue with its key and since when, for the tracker or GitHub to find it (#959)', async () => {
    // Arrange
    const row = await asked('issues.create', { issues: [issue('Envío gratis')] });
    made.createIssueFor.mockRejectedValueOnce(new DomainError('Se cortó la conexión.'));
    const failed = await confirm(row.id);

    // Act
    const again = await retry(row.id);
    await confirm(again.body.id as string);
    const twice = await retry(again.body.id as string);

    // Assert
    expect(failed.body).toMatchObject({ status: 'failed', outcome: 'No se pudo crear «Envío gratis»: Se cortó la conexión.' });
    expect(failed.body.links).toBeUndefined();
    const [first, second] = made.createIssueFor.mock.calls;
    expect(first![2]).toMatchObject({ key: keyOf(row.id, 0) });
    expect(first![4]).toBeUndefined();
    expect(second![2]).toMatchObject({ key: keyOf(row.id, 0) });
    expect(second![4]).toEqual(new Date(row.createdAt));
    expect(twice.body).toMatchObject({ status: 'done' });
  });

  it('starts again only the spec that failed, without making its issue again (#959)', async () => {
    // Arrange
    const row = await asked('issues.create', { issues: [issue('Tarifas por zona', { spec: true })] });
    spec.askSpec.mockRejectedValueOnce(new DomainError('El spec no arrancó.'));
    const failed = await confirm(row.id);

    // Act
    const again = await retry(row.id);
    const confirmed = await confirm(again.body.id as string);

    // Assert
    expect(failed.body).toMatchObject({ status: 'failed', outcome: 'No se pudo empezar el spec de «Tarifas por zona»: El spec no arrancó.' });
    expect(made.createIssueFor).toHaveBeenCalledTimes(1);
    expect(spec.askSpec).toHaveBeenCalledTimes(2);
    expect(confirmed.body).toMatchObject({ status: 'done', links: [{ id: `${SHOP}#41`, label: 'Seguir en #41 →' }] });
  });

  it("proposes from an item's chat the same card, saying where it comes from, and links the new issue (#1086)", async () => {
    // Arrange
    const row = await asked(
      'issues.create',
      { issues: [issue('Puntos por compra', { spec: true, start: 'Un punto por cada compra.' })] },
      { item: `${SHOP}#27` },
    );

    // Act
    const confirmed = await confirm(row.id);

    // Assert
    expect(row.card).toMatchObject({
      title: 'Crear el issue',
      notes: ['Se crean a tu nombre.', 'Al crear «Puntos por compra», ronin empieza su spec en web.'],
    });
    expect(row.card?.text?.value).toBe('**Puntos por compra**\n\nSale de #27.\n\nContexto de puntos por compra.');
    expect(confirmed.body).toMatchObject({ status: 'done', links: [{ id: `${SHOP}#41`, label: 'Seguir en #41 →' }] });
    expect(made.createIssueFor.mock.calls.map(([, entry, raw]) => [entry.productRepo, raw])).toEqual([
      [SHOP, { title: 'Puntos por compra', body: 'Sale de #27.\n\nContexto de puntos por compra.', after: 'spec', app: 'web', key: keyOf(row.id, 0) }],
    ]);
    expect(spec.askSpec).toHaveBeenCalledExactlyOnceWith(db, expect.objectContaining({ login: 'persona' }), {
      item: `${SHOP}#41`,
      text: 'Un punto por cada compra.',
      app: 'web',
    });
  });

  it("refuses it from an item's chat where the person has no acciones, or in another repo", async () => {
    // Act
    const unseen = await asked('issues.create', { issues: [issue('Puntos')] }, { item: `${ADMIN}#3`, repo: ADMIN });
    const elsewhere = await asked('issues.create', { issues: [issue('Puntos', { repo: OTHER })] }, { item: `${SHOP}#27` });
    const none = await asked('issues.create', { issues: [] }, { item: `${SHOP}#27` });

    // Assert
    expect(unseen.status).toBe('refused');
    expect(unseen.error).toMatch(/permiso/i);
    expect(none).toMatchObject({ status: 'refused', error: 'Falta el issue que se crea.' });
    expect(elsewhere).toMatchObject({ status: 'refused', error: `En ${OTHER} no se crean issues desde aquí: uno de ${SHOP}.` });
  });

  it('reads what needs someone at once, only of the workspace’s repos', async () => {
    // Act
    const row = await asked('today.attention');

    // Assert
    expect(row).toMatchObject({ status: 'done', card: null });
    expect((row.result?.attention as Array<{ id: string; path: string }>).map((a) => [a.id, a.path])).toEqual([
      [`${SHOP}#7`, `/${SHOP}/issues/7`],
      [`${ADMIN}#8`, `/${ADMIN}/issues/8`],
    ]);
  });
});
