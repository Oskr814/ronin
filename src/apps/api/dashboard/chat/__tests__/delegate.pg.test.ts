import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import type { Access } from '@domains/access/types.js';
import { addMessage, startConversation } from '@domains/chat/store.js';
import { askChatAction, getChatAction, type ChatAction } from '@domains/chat/actions/store.js';

// Delegar a ronin from the workspace's chat, on a real database: the issue
// is found by its tracker's key or as owner/repo#N among what the person
// sees, checked against what its own page offers them, and delegated at
// once as who asked (#1334), with the same card as the item's chat as the
// record of what was done. Invented repositories and issues.

const SHOP = 'northwind/shoppingcart';
const ADMIN = 'northwind/backoffice';
const API = 'northwind/payments';
let db: Db | null = null;

vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('@platform/db/db.js')>()), getDb: () => db }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/config/repos.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/repos.js')>()),
  loadRepos: async () => [{ productRepo: 'northwind/shoppingcart' }, { productRepo: 'northwind/backoffice' }, { productRepo: 'northwind/payments' }],
}));

// Acciones in the shop and the payments; the backoffice, only seen.
const accessOf = vi.hoisted(() => (): Access => ({
  admin: false,
  repos: [
    { repo: 'northwind/shoppingcart', role: 'todo', perms: { notas: true, aprobar: true, acciones: true, desplegar: false } },
    { repo: 'northwind/backoffice', role: 'todo', perms: { notas: true, aprobar: false, acciones: false, desplegar: false } },
    { repo: 'northwind/payments', role: 'todo', perms: { notas: true, aprobar: true, acciones: true, desplegar: false } },
  ],
}));
vi.mock('@domains/access/team.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/access/team.js')>()),
  teamAccess: async () => accessOf(),
}));

// The issues' pages: one of Linear nobody took, one already delegated, one
// of GitHub, and one of the backoffice. Each offers what its page would.
const pages = vi.hoisted(() => {
  const work = (repo: string, key: string, title: string, offered: string[], pending?: string[]) => ({
    entry: { productRepo: repo },
    ref: {
      kind: 'work',
      id: `tienda/${key}`,
      key,
      tracker: { connectionId: 'c', kind: 'work', id: `id-${key}` },
      ...(pending ? { pending: { workspace: 'tienda', repos: pending } } : {}),
    },
    detail: { work: { key, title } },
    offered,
  });
  const of: Record<string, ReturnType<typeof work> | { entry: { productRepo: string }; ref: object; detail: object; offered: string[] }> = {
    'tienda/SAN-39': work('northwind/shoppingcart', 'SAN-39', 'Checkout en un paso', ['assign', 'spec']),
    'tienda/SAN-40': work('northwind/shoppingcart', 'SAN-40', 'Guardar la dirección', ['pause-work']),
    'tienda/SAN-41': work('northwind/backoffice', 'SAN-41', 'Exportar pedidos', ['assign']),
    // Ronin doesn't have these: their page is in the first of their workspace's repos.
    'tienda/SAN-50': work('northwind/backoffice', 'SAN-50', 'Reembolsos', ['assign'], ['northwind/backoffice', 'northwind/payments', 'northwind/shoppingcart']),
    'tienda/SAN-51': work('northwind/backoffice', 'SAN-51', 'Recibos', ['assign'], ['northwind/backoffice', 'northwind/payments']),
    // Its page moved to its project's repo, with its conversation opened in the shop.
    'tienda/SAN-52': work('northwind/payments', 'SAN-52', 'Cuotas', ['assign', 'explore'], ['northwind/payments', 'northwind/shoppingcart']),
    'northwind/shoppingcart#12': {
      entry: { productRepo: 'northwind/shoppingcart' },
      ref: { kind: 'issue', number: 12 },
      detail: { issue: { number: 12, title: 'El cupón no suma' } },
      offered: ['assign'],
    },
  };

  return { of, asked: [] as string[] };
});
vi.mock('@apps/api/dashboard/items/service.js', () => ({
  itemRef: async (_access: Access, id: string) => {
    pages.asked.push(id);

    return pages.of[id] ?? null;
  },
  itemContext: async (_access: Access, id: string) => pages.of[id] ?? null,
  filesContext: async () => null,
  offeredTo: async (ctx: { offered: string[] }) => ({
    actions: ctx.offered.map((id) => ({ id, label: id === 'assign' ? 'Delegar' : id, help: 'Lo toma enseguida.' })),
    why: () => 'Esa acción no está disponible para este ítem ahora.',
  }),
}));
const acts = vi.hoisted(() => ({
  itemActionFor: vi.fn(async () => ({ ok: true })),
  commentOn: vi.fn(),
}));
vi.mock('@apps/api/dashboard/items/service/acts.js', () => acts);
// The repository's branches (#1040): one besides the main one.
vi.mock('@apps/api/dashboard/items/actions/branches.js', async () => {
  const { ActionError } = await import('@apps/api/dashboard/items/actions/view.js');

  return {
    checkBase: async (_entry: unknown, name: string) => {
      if (name === 'main') return undefined;
      if (name !== 'release/2.3') throw new ActionError(`No hay ninguna rama ${name} en northwind/shoppingcart.`);

      return name;
    },
  };
});

const { takeChatAction } = await import('../actions/take.js');
const { workspaceItem, workspaceOffered } = await import('../workspace.js');
const { NO_ITEM, NOT_SEEN, ONLY_THIS, notItsRepo, whichRepo } = await import('../actions/delegate.js');
const { NO_PERMISSION } = await import('../actions/check.js');
const { NO_MODELS, notOffered } = await import('../actions/run-models.js');

describe.skipIf(!TEST_DATABASE_URL)("delegating an issue that exists from the workspace's chat", () => {
  let drop: () => Promise<void>;
  let workspace = '';
  let conversation = '';
  let message = 0;
  let claude = '';

  beforeAll(async () => {
    ({ db, drop } = await testDb());
    const linear = (
      await db!
        .insertInto('connections')
        .values({ integration: 'linear', name: 'Linear', roles: ['issues'], actor_profile: 'personal', credential_kind: 'api_key', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    workspace = (
      await db!
        .insertInto('workspaces')
        .values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}', issues_connection_id: linear })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db!
      .insertInto('projects')
      .values([
        { workspace_id: workspace, repo: SHOP, config: '{}' },
        { workspace_id: workspace, repo: ADMIN, config: '{}' },
        { workspace_id: workspace, repo: API, config: '{}' },
      ])
      .execute();
    claude = String(
      (
        await db!
          .insertInto('connections')
          .values({
            integration: 'claude',
            name: 'Claude',
            roles: ['agent'],
            actor_profile: 'personal',
            credential_kind: 'none',
            config: JSON.stringify({ account: 'tienda' }),
          })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id,
    );
    await db!.insertInto('workspace_agents').values({ workspace_id: workspace, connection_id: claude }).execute();
    await db!.updateTable('workspaces').set({ default_agent_connection_id: claude }).where('id', '=', workspace).execute();
    await db!
      .insertInto('agent_levels')
      .values({ integration: 'claude', account: 'tienda', level: 'advanced', model: 'opus', effort: 'high', updated_by: 'jefa' })
      .execute();
  });

  afterAll(async () => {
    await drop();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    pages.asked = [];
    const opened = await startConversation(db!, { workspaceId: workspace, owner: 'persona', repo: SHOP, text: 'Lo del checkout' });
    conversation = opened.id;
    message = (await addMessage(db!, opened, { kind: 'person', author: 'persona', text: 'Que ronin empiece SAN-39', status: 'taken' })).n;
  });

  async function asked(input: Record<string, unknown>, item = workspaceItem(workspace)): Promise<ChatAction> {
    const row = await askChatAction(db!, {
      conversationId: conversation,
      messageN: message,
      repo: SHOP,
      item,
      name: 'work.delegate',
      action: 'assign',
      input,
      askedBy: 'persona',
    });
    await takeChatAction(row.id);

    return (await getChatAction(db!, row.id))!;
  }

  it('starts from the branch the person named, said on the card, as Delegar does (#1040)', async () => {
    // Act
    const card = await asked({ item: 'SAN-39', base: 'release/2.3' });

    // Assert
    expect(card.status).toBe('done');
    expect(card.card?.notes).toEqual([`Se trabaja en ${SHOP}.`, 'Lo toma enseguida.', 'Parte de la rama release/2.3.']);
    expect(acts.itemActionFor).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'tienda/SAN-39', { action: 'assign', base: 'release/2.3' }, undefined);
  });

  it('refuses a branch the repository doesn’t have', async () => {
    // Act
    const row = await asked({ item: 'SAN-39', base: 'relase/2.3' });

    // Assert
    expect(row).toMatchObject({ status: 'refused', error: 'No hay ninguna rama relase/2.3 en northwind/shoppingcart.' });
  });

  it('runs with the level the person chose, said on the card, as Modelo in Delegar does (#1137)', async () => {
    // Arrange
    const run = { agent: claude, level: 'advanced' };

    // Act
    const row = await asked({ item: 'SAN-39', run });

    // Assert
    expect(row.status).toBe('done');
    expect(row.card?.notes).toEqual([`Se trabaja en ${SHOP}.`, 'Lo toma enseguida.', 'Corre con Claude, en Avanzado (opus · high).']);
    expect(acts.itemActionFor).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'tienda/SAN-39', { action: 'assign', run }, undefined);
  });

  it('runs with a model outside the levels, in the repository it’s delegated in', async () => {
    // Arrange
    const run = { agent: claude, model: 'sonnet' };

    // Act
    const row = await asked({ item: 'SAN-50', repo: API, run });

    // Assert
    expect(row).toMatchObject({ status: 'done', repo: API });
    expect(row.card?.notes).toContain('Corre con Claude, con el modelo sonnet.');
    expect(acts.itemActionFor).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'tienda/SAN-50', { action: 'assign', repo: API, run }, undefined);
  });

  it('refuses an agent or a model its workspace doesn’t offer, without delegating it', async () => {
    // Act
    const model = await asked({ item: 'SAN-39', run: { agent: claude, model: 'gpt-9' } });
    const agent = await asked({ item: 'SAN-39', run: { agent: '999999', level: 'advanced' } });

    // Assert
    expect(model).toMatchObject({ status: 'refused', error: notOffered(SHOP), card: null });
    expect(agent).toMatchObject({ status: 'refused', error: notOffered(SHOP), card: null });
    expect(acts.itemActionFor).not.toHaveBeenCalled();
  });

  it('reads what it can be delegated with, only where the person has acciones', async () => {
    // Arrange
    const read = async (input: Record<string, unknown>) => {
      const row = await askChatAction(db!, {
        conversationId: conversation,
        messageN: message,
        repo: SHOP,
        item: workspaceItem(workspace),
        name: 'read.models',
        action: 'read.models',
        input,
        askedBy: 'persona',
      });
      await takeChatAction(row.id);

      return getChatAction(db!, row.id);
    };

    // Act
    const own = await read({});
    const seenOnly = await read({ repo: ADMIN });
    const unseen = await read({ repo: 'contoso/payroll' });

    // Assert
    expect(own).toMatchObject({ status: 'done', card: null });
    expect(own?.result).toEqual({
      repo: SHOP,
      default: { agent: claude, level: 'balanced' },
      agents: [
        {
          agent: claude,
          name: 'Claude',
          levels: [
            { level: 'fast', name: 'Rápido' },
            { level: 'balanced', name: 'Equilibrado' },
            { level: 'advanced', name: 'Avanzado', model: 'opus', effort: 'high' },
            { level: 'ultra', name: 'Ultra', model: 'opus', effort: 'high' },
          ],
          otherModels: [
            { model: 'sonnet', name: 'sonnet' },
            { model: 'haiku', name: 'haiku' },
          ],
        },
      ],
    });
    expect([seenOnly, unseen]).toEqual([
      expect.objectContaining({ status: 'refused', error: NO_MODELS }),
      expect.objectContaining({ status: 'refused', error: NO_MODELS }),
    ]);
  });

  it('offers it in the workspace where the person has acciones', async () => {
    // Act
    const offered = await workspaceOffered(db!, workspace, accessOf());

    // Assert
    expect(offered.map((o) => o.action)).toEqual(['new-issue', 'attention', 'assign']);
  });

  it("finds an issue of the tracker by its key and keeps the item's card, naming it with a link to its page", async () => {
    // Act
    const row = await asked({ item: 'san-39', text: 'Empieza por el pago' });

    // Assert
    expect(row).toMatchObject({ status: 'done', item: 'tienda/SAN-39', repo: SHOP, decidedBy: 'persona' });
    expect(row.card).toMatchObject({
      title: expect.stringMatching(/^Delegar .* SAN-39$/),
      button: 'Delegar',
      text: { label: 'Contexto', value: 'Empieza por el pago' },
      notes: [`Se trabaja en ${SHOP}.`, 'Lo toma enseguida.', expect.stringContaining('como comentario en el issue, con la cuenta de la conexión')],
      item: { id: 'tienda/SAN-39', title: 'Checkout en un paso' },
    });
    expect(pages.asked).toEqual(['tienda/SAN-39']);
  });

  it('does at once, as who asked, what Delegar does on its page, with the context as the person’s comment', async () => {
    // Act
    const row = await asked({ item: 'SAN-39', text: 'Empieza por el pago' });

    // Assert
    expect(row).toMatchObject({ status: 'done', decidedBy: 'persona' });
    expect(acts.itemActionFor).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ session: expect.objectContaining({ login: 'persona' }) }),
      'tienda/SAN-39',
      { action: 'assign', text: 'Empieza por el pago' },
      undefined,
    );
  });

  it('delegates an issue ronin doesn’t have in the repository named, said on the card, and not in the first one', async () => {
    // Act
    const row = await asked({ item: 'SAN-50', repo: API });

    // Assert
    expect(row).toMatchObject({ status: 'done', item: 'tienda/SAN-50', repo: API });
    expect(row.card?.notes).toEqual([`Se trabaja en ${API}.`, 'Lo toma enseguida.']);
    expect(acts.itemActionFor).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'tienda/SAN-50', { action: 'assign', repo: API }, undefined);
  });

  it("asks which repository from the issue's own chat too", async () => {
    // Act
    const without = await asked({}, 'tienda/SAN-50');
    const named = await asked({ repo: API }, 'tienda/SAN-50');

    // Assert
    expect(without).toMatchObject({ status: 'refused', error: whichRepo('SAN-50', [API, SHOP]) });
    expect(named).toMatchObject({ status: 'done', repo: API });
  });

  it('takes the only repository where the person has acciones, said on the card', async () => {
    // Act
    const row = await asked({ item: 'SAN-51' });

    // Assert
    expect(row).toMatchObject({ status: 'done', repo: API });
    expect(row.card?.notes[0]).toBe(`Se trabaja en ${API}.`);
  });

  it('finds a GitHub issue as owner/repo#N', async () => {
    // Act
    const row = await asked({ item: `${SHOP}#12` });

    // Assert
    expect(row).toMatchObject({ status: 'done', item: `${SHOP}#12` });
    expect(row.card).toMatchObject({ title: expect.stringMatching(/^Delegar .*12$/), item: { id: `${SHOP}#12`, title: 'El cupón no suma' } });
  });

  it.each([
    ['without an issue', {}, NO_ITEM],
    ['an issue the person does not see', { item: 'SAN-99' }, NOT_SEEN],
    ['a number without its repository', { item: '#12' }, NOT_SEEN],
    ['an issue already delegated', { item: 'SAN-40' }, 'Esa acción no está disponible para este ítem ahora.'],
    ['an issue of a repository without acciones', { item: 'SAN-41' }, NO_PERMISSION],
    ['without saying which of several repositories', { item: 'SAN-50' }, whichRepo('SAN-50', [API, SHOP])],
    ['a named repository without acciones', { item: 'SAN-50', repo: ADMIN }, NO_PERMISSION],
    ['a repository that is not one of its workspace', { item: 'SAN-51', repo: SHOP }, notItsRepo(SHOP, [ADMIN, API])],
    ['another repository than the one it is in', { item: 'SAN-39', repo: API }, notItsRepo(API, [SHOP])],
  ])('refuses it %s, with the reason in one line', async (_, input, why) => {
    // Act
    const row = await asked(input);

    // Assert
    expect(row).toMatchObject({ status: 'refused', error: why, card: null });
    expect(acts.itemActionFor).not.toHaveBeenCalled();
  });

  it("delegates from an item's chat only its page's issue", async () => {
    // Act
    const own = await asked({ item: '#12' }, `${SHOP}#12`);
    const other = await asked({ item: 'SAN-39' }, `${SHOP}#12`);

    // Assert
    expect(own).toMatchObject({ status: 'done', item: `${SHOP}#12` });
    expect(own.card?.item).toBeUndefined();
    expect(other).toMatchObject({ status: 'refused', error: ONLY_THIS });
  });

  it("does in its page's repository what the chat of an issue ronin doesn't have asks, though it was opened in another", async () => {
    // Arrange
    const ask = async (name: string, action: string, item: string) => {
      const row = await askChatAction(db!, { conversationId: conversation, messageN: message, repo: SHOP, item, name, action, input: {}, askedBy: 'persona' });
      await takeChatAction(row.id);

      return getChatAction(db!, row.id);
    };

    // Act
    const read = await ask('page.actions', 'page.actions', 'tienda/SAN-52');
    const explored = await ask('issue.explore', 'explore', 'tienda/SAN-52');
    const elsewhere = await ask('page.actions', 'page.actions', 'tienda/SAN-41');

    // Assert
    expect(read).toMatchObject({ status: 'done', repo: API });
    expect(explored).toMatchObject({ status: 'done', repo: API });
    expect(acts.itemActionFor).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'tienda/SAN-52', { action: 'explore' }, undefined);
    expect(elsewhere).toMatchObject({ status: 'refused', repo: SHOP });
  });
});
