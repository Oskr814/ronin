import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import { CHAT_ACTION_OF, type ChatActionName } from '@platform/actions/catalog/chat.js';
import type { Access } from '@domains/access/types.js';
import { addMessage, openConversation } from '@domains/chat/store.js';
import { askChatAction, getChatAction, type ChatAction } from '@domains/chat/actions/store.js';
import type { ActionView } from '@apps/api/dashboard/items/types.js';

// The rest of the page's buttons, asked from the chat (#1146, 1), on a real
// database: each one waits on a card with the page's words, and the click
// does what the button does; none of it when the page doesn't offer it.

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
  'resolve-conflicts': 'Resolver conflictos en #27',
  'auto-merge-on': 'Activar el auto-merge en #27',
  'auto-merge-off': 'Desactivar el auto-merge en #27',
  'internal-review': 'Pedir la review interna en #27',
  'pause-work': 'Pausar',
  'cancel-run': 'Cancelar la corrida',
  'resume-work': 'Reanudar',
  'finish-work': 'Marcar como hecho',
  'discard-work': 'Descartar',
  'close-issue': 'Cerrar el issue',
  spike: 'Investigar (spike)',
  prototype: 'Prototipar',
  explore: 'Explorar',
  'link-pr': 'Vincular un pull request',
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
const WHY = { required: false, label: 'Por qué (opcional)', placeholder: '' };
const OPEN_PR = { number: 31, title: 'Corrige el total con descuento', branch: 'fix/total', author: 'persona', draft: false };

describe.skipIf(!TEST_DATABASE_URL)("the page's buttons, asked from the chat", () => {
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
    page.actions = [
      ...['resolve-conflicts', 'auto-merge-on', 'auto-merge-off', 'internal-review', 'resume-work'].map((id) => listed(id)),
      listed('pause-work', { text: WHY }),
      listed('cancel-run', { text: WHY }),
      listed('finish-work', { text: WHY }),
      listed('discard-work'),
      listed('close-issue', { text: WHY }),
      listed('spike', { text: WHY }),
      listed('prototype', { text: WHY, apps: ['web'] }),
      listed('explore', { text: WHY, apps: ['web', 'backoffice'] }),
      listed('link-pr', { prs: [OPEN_PR] }),
    ];
    n++;
    const opened = await openConversation(db!, REPO, { item: `${REPO}#${3000 + n}`, kind: 'issue', related: [] });
    conversation = opened.id;
    message = (await addMessage(db!, opened, { kind: 'person', author: 'persona', text: 'Ciérralo, ya no hace falta', status: 'taken' })).n;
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

  it.each([
    ['pr.resolve-conflicts', {}, 'Resolver los conflictos del pull request #27', 'Resolver conflictos'],
    ['pr.auto-merge-on', {}, 'Activar el auto-merge del pull request #27', 'Activar el auto-merge'],
    ['pr.auto-merge-off', {}, 'Desactivar el auto-merge del pull request #27', 'Desactivar el auto-merge'],
    ['pr.internal-review', {}, 'Pedir la review interna del pull request #27', 'Pedir la review interna'],
    ['work.pause', {}, 'Pausar el issue #12', 'Pausar'],
    ['work.resume', {}, 'Reanudar el issue #12', 'Reanudar'],
    ['work.finish', {}, 'Marcar como hecho el issue #12', 'Marcar como hecho'],
    ['work.discard', {}, 'Descartar el issue #12', 'Descartar'],
    ['issue.close', {}, 'Cerrar el issue #12', 'Cerrar el issue'],
    ['issue.spike', {}, 'Investigar el issue #12', 'Investigar (spike)'],
    ['issue.prototype', {}, 'Prototipar el issue #12', 'Prototipar'],
    ['issue.explore', { app: 'web' }, 'Explorar con el foco en el issue #12', 'Explorar'],
  ] as Array<[ChatActionName, Record<string, unknown>, string, string]>)('leaves %s as a card: «%s»', async (name, input, title, button) => {
    // Act
    const row = await asked(name, input);

    // Assert
    expect(row.status).toBe('pending');
    expect(row.card).toMatchObject({ title, button, notes: [`Ayuda de ${CHAT_ACTION_OF[name]!.action}.`] });
    expect(acts.itemActionFor).not.toHaveBeenCalled();
  });

  it('shows the reason whole on the card, and closes the issue with it on the click', async () => {
    // Arrange
    const card = await asked('issue.close', { reason: 'Lo cubre otro issue' });

    // Act
    const confirmed = await confirm(card.id);

    // Assert
    expect(card.card?.text).toEqual({ label: 'Motivo', value: 'Lo cubre otro issue' });
    expect(confirmed).toMatchObject({ status: 200, body: { status: 'done', outcome: 'Hecho.' } });
    expect(acts.itemActionFor).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ session: expect.objectContaining({ login: 'persona' }) }),
      ISSUE,
      { action: 'close-issue', text: 'Lo cubre otro issue' },
      undefined,
    );
  });

  it('does on the click what each button sends: the action, and its app and text when it takes them', async () => {
    // Arrange
    const cards = [
      await asked('pr.resolve-conflicts'),
      await asked('work.pause', { reason: 'Espera un cambio a mano' }),
      await asked('run.cancel', { reason: 'Va por otro camino' }),
      await asked('issue.prototype', { text: 'En el teléfono' }),
      await asked('issue.explore', { app: 'backoffice' }),
    ];

    // Act
    for (const card of cards) await confirm(card.id);

    // Assert
    expect(acts.itemActionFor.mock.calls.map((call) => (call as unknown[])[2])).toEqual([
      { action: 'resolve-conflicts' },
      { action: 'pause-work', text: 'Espera un cambio a mano' },
      { action: 'cancel-run', text: 'Va por otro camino' },
      { action: 'prototype', app: 'web', text: 'En el teléfono' },
      { action: 'explore', app: 'backoffice' },
    ]);
  });

  it('refuses a reason where the button takes none: discarding a work of another tracker', async () => {
    // Act
    const row = await asked('work.discard', { reason: 'Ya no hace falta' });

    // Assert
    expect(row).toMatchObject({ status: 'refused', error: 'Aquí no lleva un motivo: se hace sin él.' });
  });

  it('refuses exploring without the app when the repository has several', async () => {
    // Act
    const row = await asked('issue.explore');

    // Assert
    expect(row).toMatchObject({ status: 'refused', error: 'Falta la aplicación: una de web, backoffice.' });
  });

  it('links one of the pull requests the page offers, named on the card', async () => {
    // Arrange
    const card = await asked('work.link-pr', { pr: 31 });

    // Act
    await confirm(card.id);

    // Assert
    expect(card.card).toMatchObject({ title: 'Vincular el pull request #31 al issue #12', notes: ['Corrige el total con descuento', 'Ayuda de link-pr.'] });
    expect(acts.itemActionFor).toHaveBeenCalledExactlyOnceWith(expect.anything(), ISSUE, { action: 'link-pr', pr: 31 }, undefined);
  });

  it('refuses linking a pull request the page doesn’t offer', async () => {
    // Act
    const row = await asked('work.link-pr', { pr: 99 });

    // Assert
    expect(row.status).toBe('refused');
    expect(row.error).toMatch(/^Ese pull request no se puede vincular aquí/);
  });

  it('refuses each one when the page doesn’t offer it', async () => {
    // Arrange
    page.actions = [];

    // Act
    const rows = [await asked('pr.resolve-conflicts'), await asked('work.pause'), await asked('issue.spike')];

    // Assert
    expect(rows.map((r) => r.status)).toEqual(['refused', 'refused', 'refused']);
  });
});
