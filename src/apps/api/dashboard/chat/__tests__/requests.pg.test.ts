import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getDb } from '@platform/db/db.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import type { Access } from '@domains/access/types.js';
import type { PortalRequest } from '@domains/portal/types.js';
import type { ChatOffer } from '@domains/chat/types.js';

// Deciding a person's request in the chat of its page (#1467): whose
// conversation it opens, what's offered there, and what each action does.
// Invented requests.

useTestDb(['conversations', 'chat_actions', 'portal_requests', 'portal_users']);

const REPO = 'northwind/shoppingcart';

vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/notify/notifier.js', () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock('@platform/config/repos.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/repos.js')>()),
  loadRepos: async () => [{ productRepo: 'northwind/shoppingcart' }],
}));
vi.mock('@domains/portal/launch.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/portal/launch.js')>()),
  launchPortalWorker: vi.fn(async () => {}),
}));
const team = vi.hoisted(() => ({ acciones: true, repo: 'northwind/shoppingcart' }));
const access = (): Access =>
  ({ admin: false, repos: [{ repo: team.repo, role: 'todo', perms: { notas: true, aprobar: true, acciones: team.acciones, desplegar: false } }] }) as Access;
vi.mock('@domains/access/team.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/access/team.js')>()),
  teamAccess: async () => access(),
}));

// Its issue's page: it can be delegated, or its spec asked for.
vi.mock('@apps/api/dashboard/items/service.js', () => {
  const page = async (_: Access, id: string) => {
    const number = /^northwind\/shoppingcart#(\d+)$/.exec(id)?.[1];

    return number ? { entry: { productRepo: 'northwind/shoppingcart' }, ref: { kind: 'issue', number: Number(number) }, gh: undefined, detail: {} } : null;
  };

  return { itemRef: page, itemContext: page, actionsOf: async () => ['assign', 'spec', 'comment'].map((id) => ({ id })), filesContext: async () => null };
});
const acts = vi.hoisted(() => ({ itemActionFor: vi.fn(async (..._: unknown[]) => ({ ok: true })), commentOn: vi.fn() }));
vi.mock('@apps/api/dashboard/items/service/acts.js', () => acts);
const spec = vi.hoisted(() => ({ askSpec: vi.fn(async (..._: unknown[]) => ({})) }));
vi.mock('@apps/api/dashboard/spec/ask.js', () => spec);

const { createUser } = await import('@domains/access/accounts.js');
const { createRequest, getRequest, updateRequest } = await import('@domains/portal/requests.js');
const { openConversation } = await import('@domains/chat/store.js');
const { askChatAction } = await import('@domains/chat/actions/store.js');
const { CHAT_ACTION_OF } = await import('@platform/actions/catalog/chat.js');
const { takeChatAction } = await import('../actions/take.js');
const { confirmChatAction } = await import('../actions/confirm.js');
const { itemOffered } = await import('../offered.js');
const { itemViewed } = await import('../viewed.js');

const who = () => ({ access: access(), login: 'ana-dev' });
const person = () => ({ access: access(), session: { login: 'ana-dev', token: 't' } }) as never;

async function request(over: Partial<PortalRequest> = {}): Promise<PortalRequest> {
  const user = await createUser({ email: `persona${Math.random()}@gmail.com`, name: 'Laura Paz', grants: [], createdBy: 'ana-dev' });
  const r = await createRequest({ userId: user.id, repo: REPO, app: 'backoffice', text: 'Un reporte de facturas vencidas', images: [] });
  await updateRequest(r.number, (x) => {
    Object.assign(x, { status: 'big', issue: { number: 48, url: '' } }, over);
  });

  return (await getRequest(r.number))!;
}

// What ronin asks for in the request's chat, as the session leaves it.
async function ask(r: PortalRequest, name: 'request.propose' | 'request.decide' | 'request.message', input: Record<string, unknown>) {
  const viewed = await itemViewed(who(), getDb(), `P-${r.number}`);
  const conversation = await openConversation(getDb(), REPO, viewed!.place);
  const row = await askChatAction(getDb(), {
    conversationId: conversation.id,
    messageN: null,
    repo: REPO,
    item: `P-${r.number}`,
    name,
    action: CHAT_ACTION_OF[name].action,
    input,
    askedBy: 'ana-dev',
  });

  return (await takeChatAction(row.id))!;
}

const requestActs = (offered: ChatOffer[]) => offered.map((o) => o.action).filter((a) => a.startsWith('request-') || a === 'assign' || a === 'spec');

beforeEach(() => {
  Object.assign(team, { acciones: true, repo: REPO });
  vi.clearAllMocks();
});

describe('the chat of a request', () => {
  it('is its issue’s once it has one, and its own before', async () => {
    // Arrange
    const [big, small] = [await request(), await request({ status: 'awaiting-dev', issue: undefined })];

    // Act
    const [withIssue, alone, issue] = await Promise.all([`P-${big.number}`, `P-${small.number}`, `${REPO}#48`].map((id) => itemViewed(who(), getDb(), id)));

    // Assert
    expect(withIssue).toMatchObject({ place: { item: `P-${big.number}`, kind: 'request', related: [`${REPO}#48`] }, entry: { productRepo: REPO } });
    expect(alone).toMatchObject({ place: { kind: 'request', related: [] }, entry: { productRepo: REPO }, conversation: null });
    expect(issue?.place.kind).toBe('issue');
  });

  it('is not there for who does not see its repository, nor for one that is only a conversation', async () => {
    // Arrange
    const [asked, talk] = [await request(), await request({ talk: true })];

    // Act
    const ofTalk = await itemViewed(who(), getDb(), `P-${talk.number}`);
    team.repo = 'contoso/payroll';
    const unseen = await itemViewed(who(), getDb(), `P-${asked.number}`);

    // Assert
    expect([ofTalk, unseen]).toEqual([null, null]);
  });

  it('offers deciding it while it waits, in place of its issue’s own buttons, and only to who has acciones', async () => {
    // Arrange
    const [waiting, taken] = [await request(), await request({ direct: { by: 'ana-dev', at: '' } })];
    const items = (r: PortalRequest) => [`P-${r.number}`, `${REPO}#48`];

    // Act
    const [before, after] = [await itemOffered(who(), items(waiting)), await itemOffered(who(), items(taken))];
    team.acciones = false;
    const reader = await itemOffered(who(), items(waiting));

    // Assert
    expect(requestActs(before)).toEqual(['request-propose', 'request-decide', 'request-message']);
    expect(requestActs(after)).toEqual(['assign', 'spec', 'request-message']);
    expect(requestActs(reader)).toEqual(['assign', 'spec']);
  });
});

describe('how a big one is done', () => {
  it('waits on a card with two buttons, and does what is pressed', async () => {
    // Arrange
    const [first, second] = [await request(), await request()];
    const text = '- Filtro «Vencidas» en Facturas.';

    // Act
    const [direct, other] = [await ask(first, 'request.propose', { how: 'direct', text }), await ask(second, 'request.propose', { how: 'direct', text })];
    const untouched = acts.itemActionFor.mock.calls.length + spec.askSpec.mock.calls.length;
    const done = await confirmChatAction(person(), direct.id);
    const asSpec = await confirmChatAction(person(), other.id, undefined, true);

    // Assert
    expect(direct).toMatchObject({ status: 'pending', card: { title: 'Lo que se haría', button: 'Hacerlo directo', other: { label: 'Pedir un spec' } } });
    expect(untouched).toBe(0);
    expect(acts.itemActionFor.mock.calls).toEqual([[expect.anything(), `${REPO}#48`, { action: 'assign', text }, undefined]]);
    expect(done).toMatchObject({ status: 200, view: { outcome: expect.stringContaining('Lo acordado quedó en #48'), links: [{ id: `${REPO}#48` }] } });
    expect(await getRequest(first.number)).toMatchObject({ status: 'big', direct: { by: 'ana-dev' } });
    expect(spec.askSpec.mock.calls).toEqual([[expect.anything(), expect.anything(), { item: `${REPO}#48`, app: 'backoffice', text }]]);
    expect(asSpec.view.outcome).toBe('El spec empezó en #48, con lo que ya se habló aquí.');
    expect((await getRequest(second.number))?.direct).toBeUndefined();
  });

  it('decided at once, closes what was proposed; and it is not decided twice', async () => {
    // Arrange
    const r = await request();
    const proposed = await ask(r, 'request.propose', { how: 'spec', text: 'Quién recibe los avisos.' });

    // Act
    const decided = await ask(r, 'request.decide', { how: 'direct' });
    const again = await ask(r, 'request.decide', { how: 'direct' });
    const late = await confirmChatAction(person(), proposed.id);

    // Assert
    expect(decided).toMatchObject({ status: 'done', decidedBy: 'ana-dev' });
    expect(again).toMatchObject({ status: 'refused', error: 'Este pedido ya no espera la decisión del equipo.' });
    expect(late).toMatchObject({ status: 409, view: { status: 'done' } });
    expect(acts.itemActionFor).toHaveBeenCalledTimes(1);
  });

  it('stays to be decided when its issue could not be delegated', async () => {
    // Arrange
    const r = await request();
    acts.itemActionFor.mockRejectedValueOnce(new Error('GitHub no responde'));

    // Act
    const failed = await ask(r, 'request.decide', { how: 'direct' });

    // Assert
    expect(failed.status).toBe('failed');
    expect((await getRequest(r.number))?.direct).toBeUndefined();
  });
});

describe('one that waits for the team’s approval', () => {
  it('is approved with what was agreed, and has no spec', async () => {
    // Arrange
    const r = await request({ status: 'awaiting-dev', issue: undefined });

    // Act
    const asSpec = await ask(r, 'request.decide', { how: 'spec' });
    const proposed = await ask(r, 'request.propose', { how: 'direct', text: 'También en el PDF.' });
    await confirmChatAction(person(), proposed.id);

    // Assert
    expect(asSpec).toMatchObject({ status: 'refused', error: expect.stringContaining('Solo un pedido grande') });
    expect(proposed.card).toMatchObject({ button: 'Aprobar con revisión' });
    expect(proposed.card).not.toHaveProperty('other');
    expect(await getRequest(r.number)).toMatchObject({ status: 'approved', devDecision: { kind: 'review', by: 'ana-dev', note: 'También en el PDF.' } });
  });
});

describe('writing to who asked', () => {
  it('waits for a click, unless they said to send it', async () => {
    // Arrange
    const r = await request();
    const written = async () => (await getRequest(r.number))!.messages.filter((m) => m.from === 'team').map((m) => m.text);

    // Act
    const card = await ask(r, 'request.message', { text: '¿Solo en Facturas?' });
    const before = await written();
    const sent = await confirmChatAction(person(), card.id);
    const now = await ask(r, 'request.message', { text: 'Ya lo vemos.', now: true });

    // Assert
    expect(card).toMatchObject({ status: 'pending', card: { title: 'Mensaje para Laura', button: 'Enviar a Laura' } });
    expect(before).toEqual([]);
    expect(sent.view.outcome).toBe('Enviado. Cuando Laura responda, aparece aquí.');
    expect(now.status).toBe('done');
    expect(await written()).toEqual(['¿Solo en Facturas?', 'Ya lo vemos.']);
  });
});
