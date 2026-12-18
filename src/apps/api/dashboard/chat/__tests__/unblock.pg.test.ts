import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import { CHAT_ACTION_OF, type ChatActionName } from '@platform/actions/catalog/chat.js';
import type { Access } from '@domains/access/types.js';
import { addMessage, openConversation } from '@domains/chat/store.js';
import { askChatAction, getChatAction, type ChatAction } from '@domains/chat/actions/store.js';
import type { ActionView } from '@apps/api/dashboard/items/types.js';

// A blocked work taken up again from the chat (#1085), on a real database:
// the answer goes at once, as Destrabar; trying again, the spec, the writes
// and the checks wait on a card; and none of it when the page doesn't offer it.

const REPO = 'northwind/shoppingcart';
const ISSUE = `${REPO}#12`;
let db: Db | null = null;

vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('@platform/db/db.js')>()), getDb: () => db }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/config/repos.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/repos.js')>()),
  loadRepos: async () => [{ productRepo: 'northwind/shoppingcart' }],
}));

const page = vi.hoisted(() => ({ actions: [] as object[] }));
const accessOf = vi.hoisted(() => (): Access => ({
  admin: false,
  repos: [{ repo: 'northwind/shoppingcart', role: 'todo', perms: { notas: true, aprobar: true, acciones: true, desplegar: false } }],
}));
vi.mock('@domains/access/team.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/access/team.js')>()),
  teamAccess: async () => accessOf(),
}));
vi.mock('@apps/api/dashboard/items/service.js', () => ({
  itemContext: async (_: Access, id: string) =>
    id === 'northwind/shoppingcart#12'
      ? { entry: { productRepo: 'northwind/shoppingcart' }, ref: { kind: 'issue', number: 12, pr: 27 }, gh: undefined, detail: { pr: { number: 27 } } }
      : null,
  filesContext: async () => null,
  offeredTo: async () => ({ actions: page.actions, why: () => 'La página no lo ofrece ahora.' }),
}));
const acts = vi.hoisted(() => ({
  decideFor: vi.fn(async () => ({})),
  filesActionFor: vi.fn(async () => ({})),
  itemActionFor: vi.fn(async () => ({ ok: true })),
}));
vi.mock('@apps/api/dashboard/items/service/acts.js', () => acts);
const spec = vi.hoisted(() => ({ askSpec: vi.fn(async () => ({ id: 's1' })) }));
vi.mock('@apps/api/dashboard/spec/ask.js', () => spec);

const { takeChatAction } = await import('../actions/take.js');
const { chatRoutes } = await import('../routes.js');

const LABELS: Record<string, string> = {
  unblock: 'Destrabar',
  spec: 'Convertir en spec',
  'retry-writes': 'Reintentar la escritura a GitHub',
  'rerun-checks': 'Relanzar los checks fallidos en #27',
};
const listed = (id: string, over: Partial<ActionView> = {}) => ({
  id,
  label: LABELS[id],
  place: 'menu',
  confirm: true,
  command: id,
  help: `Ayuda de ${id}.`,
  ...over,
});
const ANSWER = { required: false, label: 'Tu respuesta', placeholder: '' };

describe.skipIf(!TEST_DATABASE_URL)('a blocked work, taken up again from the chat', () => {
  let drop: () => Promise<void>;
  let n = 0;
  let conversation = '';
  let message = 0;

  beforeAll(async () => {
    const made = await testDb();
    db = made.db;
    drop = made.drop;
  });

  afterAll(async () => {
    await drop();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    page.actions = [listed('unblock', { text: ANSWER }), listed('spec', { apps: ['web'] }), listed('retry-writes'), listed('rerun-checks')];
    n++;
    const opened = await openConversation(db!, REPO, { item: `${REPO}#${2000 + n}`, kind: 'issue', related: [] });
    conversation = opened.id;
    message = (await addMessage(db!, opened, { kind: 'person', author: 'persona', text: 'Con IVA incluido', status: 'taken' })).n;
  });

  async function asked(name: ChatActionName, input: Record<string, unknown> = {}): Promise<ChatAction> {
    const action = CHAT_ACTION_OF[name]!.action;
    const row = await askChatAction(db!, { conversationId: conversation, messageN: message, repo: REPO, item: ISSUE, name, action, input, askedBy: 'persona' });
    await takeChatAction(row.id);

    return (await getChatAction(db!, row.id))!;
  }

  async function confirm(id: string) {
    const res = await chatRoutes().request(`/actions/${id}/confirm`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }, {
      session: { login: 'persona', token: 't' },
      access: accessOf(),
    } as never);

    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }

  it('unblocks at once with the person’s answer, as Destrabar does from the questions', async () => {
    // Arrange
    const answer = 'Respuestas a las preguntas del issue:\n\n1. ¿El total muestra el IVA?\n   Respuesta: Sí, incluido en cada línea';

    // Act
    const row = await asked('work.answer', { answer });

    // Assert
    expect(row).toMatchObject({ status: 'done', card: null, decidedBy: 'persona' });
    expect(acts.itemActionFor).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ session: { login: 'persona', token: '' } }),
      ISSUE,
      { action: 'unblock', text: answer },
      undefined,
    );
  });

  it('refuses an answer where Destrabar takes none: a work of another tracker', async () => {
    // Arrange
    page.actions = [listed('unblock')];

    // Act
    const row = await asked('work.answer', { answer: 'Sí' });

    // Assert
    expect(row.status).toBe('refused');
    expect(row.error).toMatch(/^Aquí Destrabar no lleva una respuesta/);
    expect(acts.itemActionFor).not.toHaveBeenCalled();
  });

  it.each([
    ['work.retry', {}, 'Retomar el issue #12', 'Destrabar'],
    ['work.spec', { text: 'Empieza por el total del carrito' }, 'Convertir en spec el issue #12', 'Convertir en spec'],
    ['writes.retry', {}, 'Reintentar la escritura a GitHub', 'Reintentar la escritura a GitHub'],
    ['checks.rerun', {}, 'Relanzar los checks fallidos del pull request #27', 'Relanzar los checks fallidos en #27'],
  ] as Array<[ChatActionName, Record<string, unknown>, string, string]>)('leaves %s as a card: «%s»', async (name, input, title, button) => {
    // Act
    const row = await asked(name, input);

    // Assert
    expect(row.status).toBe('pending');
    expect(row.card).toMatchObject({ title, button, notes: [`Ayuda de ${CHAT_ACTION_OF[name]!.action}.`] });
    expect(Object.values(acts).every((fn) => fn.mock.calls.length === 0)).toBe(true);
  });

  it('shows whole on the spec’s card where it starts, in the person’s name', async () => {
    // Act
    const row = await asked('work.spec', { text: 'Empieza por el total del carrito' });

    // Assert
    expect(row.card?.text).toEqual({ label: 'Por dónde empezar', value: 'Empieza por el total del carrito' });
  });

  it('asks for the spec as the person who confirms it, on the only app there is', async () => {
    // Arrange
    const card = await asked('work.spec', { text: 'Empieza por el total del carrito' });

    // Act
    const confirmed = await confirm(card.id);

    // Assert
    expect(confirmed).toMatchObject({ status: 200, body: { status: 'done', outcome: 'Hecho.' } });
    expect(spec.askSpec).toHaveBeenCalledExactlyOnceWith(db, expect.objectContaining({ login: 'persona' }), {
      item: ISSUE,
      text: 'Empieza por el total del carrito',
      app: 'web',
    });
  });

  it('tries the writes and the checks again on the click, and takes the work up again without an answer', async () => {
    // Arrange
    const cards = [await asked('writes.retry'), await asked('checks.rerun'), await asked('work.retry')];

    // Act
    for (const card of cards) await confirm(card.id);

    // Assert
    expect(acts.itemActionFor.mock.calls.map((call) => (call as unknown[])[2])).toEqual([
      { action: 'retry-writes' },
      { action: 'rerun-checks' },
      { action: 'unblock' },
    ]);
  });

  it.each(['work.answer', 'work.retry', 'work.spec', 'writes.retry', 'checks.rerun'] as ChatActionName[])(
    'refuses %s when the page doesn’t offer it: the work isn’t blocked',
    async (name) => {
      // Arrange
      page.actions = [];

      // Act
      const row = await asked(name, name === 'work.answer' ? { answer: 'Sí' } : {});

      // Assert
      expect(row).toMatchObject({ status: 'refused', error: 'La página no lo ofrece ahora.' });
    },
  );
});
