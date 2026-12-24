import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import type { Access } from '@domains/access/types.js';

// The parts of a plan changed from the chat (#1241), on a real database:
// spec #14 with three parts, the first one merged, and the third needs the second.

const REPO = 'northwind/shoppingcart';
const ITEM = `${REPO}#14`;
let db: Db | null = null;
let acts = true;

vi.mock('@platform/db/db.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/db/db.js')>()),
  getDb: () => db,
}));
vi.mock('@platform/config/repos.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/repos.js')>()),
  loadRepos: async () => [{ productRepo: REPO }],
}));
vi.mock('@domains/access/team.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/access/team.js')>()),
  teamAccess: async () => access(),
}));
vi.mock('@apps/api/dashboard/items/service.js', () => ({
  itemRef: async (_access: Access, id: string) => (id === ITEM ? { entry: { productRepo: REPO }, ref: { kind: 'issue', number: 14 }, gh: null } : null),
}));
// GitHub's, which shows the parts as sub-issues.
vi.mock('@domains/model/writes-tracker.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/model/writes-tracker.js')>()),
  showsTasks: async () => true,
}));

const { planChangeCard, planOfItem } = await import('../actions/plan-change.js');
const { takeChatAction } = await import('../actions/take.js');
const { confirmChatAction, retryChatAction } = await import('../actions/confirm.js');
const { askChatAction, getChatAction, leaveCard, moveChatAction } = await import('@domains/chat/actions/store.js');
const { planMark, startPart, partStopped } = await import('@domains/model/plan-parts.js');
const { CHAT_ACTION_OF } = await import('@platform/actions/catalog/chat.js');

const access = (): Access => ({
  admin: false,
  repos: [{ repo: REPO, role: 'todo', perms: { notas: true, aprobar: true, acciones: acts, desplegar: false } }],
});

describe.skipIf(!TEST_DATABASE_URL)('the parts of a plan, from the chat', () => {
  let drop: () => Promise<void>;
  let work: string;
  let conversation: string;

  beforeAll(async () => {
    const made = await testDb();
    db = made.db;
    drop = made.drop;
  });
  afterAll(async () => drop());

  beforeEach(async () => {
    acts = true;
    for (const table of ['conversations', 'outbox', 'events', 'runs', 'external_refs', 'tasks', 'works', 'projects', 'workspaces', 'connections'] as const)
      await db!.deleteFrom(table).execute();
    const connection = (
      await db!
        .insertInto('connections')
        .values({ integration: 'github', name: 'github', roles: ['issues', 'code'], actor_profile: 'service_account', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const workspace = (
      await db!
        .insertInto('workspaces')
        .values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}', issues_connection_id: connection, code_connection_id: connection })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const project = (await db!.insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).returning('id').executeTakeFirstOrThrow())
      .id;
    work = (
      await db!
        .insertInto('works')
        .values({
          workspace_id: workspace,
          project_id: project,
          key: ITEM,
          title: 'Historial de pedidos',
          origin: 'assigned',
          state: 'in_progress',
          options: JSON.stringify({ planned: true }),
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db!
      .insertInto('external_refs')
      .values({ entity_type: 'work', entity_id: work, connection_id: connection, kind: 'work', external_id: ITEM })
      .execute();
    const parts = [
      { title: 'La lista', state: 'merged', needs: [] },
      { title: 'Los filtros', state: 'pending', needs: [1] },
      { title: 'Exportar', state: 'pending', needs: [2] },
    ] as const;
    for (const [i, p] of parts.entries())
      await db!
        .insertInto('tasks')
        .values({ work_id: work, position: i + 1, title: p.title, body: `Detalle de ${p.title}`, depends_on: JSON.stringify(p.needs), state: p.state })
        .execute();
    conversation = (await db!.insertInto('conversations').values({ kind: 'item', repo: REPO }).returning('id').executeTakeFirstOrThrow()).id;
    await db!.insertInto('conversation_items').values({ conversation_id: conversation, item: ITEM, kind: 'issue' }).execute();
  });

  const PERSON = () => ({ session: { login: 'ana-dev', token: '' }, access: access() });
  const asked = async (name: keyof typeof CHAT_ACTION_OF, input: Record<string, unknown> = {}) => {
    const { id } = await askChatAction(db!, {
      conversationId: conversation,
      messageN: null,
      repo: REPO,
      item: ITEM,
      name,
      action: CHAT_ACTION_OF[name]!.action,
      input,
      askedBy: 'ana-dev',
    });

    return id;
  };
  const ask = async (name: keyof typeof CHAT_ACTION_OF, input: Record<string, unknown> = {}) => (await takeChatAction(await asked(name, input)))!;
  // A card left pending before the chat did things at once (#1334).
  const left = async (name: keyof typeof CHAT_ACTION_OF, input: Record<string, unknown>) => {
    const id = await asked(name, input);
    const card = await planChangeCard((await getChatAction(db!, id))!, PERSON());
    if ('why' in card) throw new Error(card.why);

    return (await leaveCard(db!, id, card.card, card.mark))!;
  };
  const confirm = (id: string) => confirmChatAction(PERSON(), id);
  const parts = async () =>
    (await db!.selectFrom('tasks').select(['position', 'title', 'depends_on']).where('work_id', '=', work).orderBy('position').execute()).map((t) => [
      t.position,
      t.title,
      t.depends_on,
    ]);
  const kinds = async () => (await db!.selectFrom('events').select('kind').where('entity_type', '=', 'task').orderBy('id').execute()).map((e) => e.kind);
  const reflected = async () => {
    const last = await db!.selectFrom('outbox').select('payload').where('operation', '=', 'issues.reflectTasks').orderBy('id', 'desc').executeTakeFirst();

    return (last?.payload as { tasks: Array<{ position: number; title: string }> } | undefined)?.tasks.map((t) => [t.position, t.title]);
  };

  it('reads the plan, with which parts may change', async () => {
    const read = await ask('read.plan');

    expect(read).toMatchObject({ status: 'done', card: null });
    expect(read.result!.parts).toMatchObject([
      { part: 1, title: 'La lista', canChange: false },
      { part: 2, title: 'Los filtros', body: 'Detalle de Los filtros', dependsOn: [1], canChange: true },
      { part: 3, title: 'Exportar', canChange: true },
    ]);
  });

  it('adds one in the middle at once: the rest move, what they need too, and the tracker follows', async () => {
    // Act
    const card = await ask('plan.add-part', { at: 2, title: 'El buscador', body: 'Busca por número', dependsOn: [1] });

    // Assert
    expect(card).toMatchObject({
      status: 'done',
      decidedBy: 'ana-dev',
      card: { title: 'Agregar la parte 2: El buscador', button: 'Agregar la parte', notes: ['Las 2 partes que siguen suben un número.'] },
    });
    expect(card.card!.text!.value).toBe('El buscador\n\nBusca por número\n\nDepende de la parte 1.');
    expect(await parts()).toEqual([
      [1, 'La lista', []],
      [2, 'El buscador', [1]],
      [3, 'Los filtros', [1]],
      [4, 'Exportar', [3]],
    ]);
    expect(await kinds()).toEqual(['task.updated', 'task.updated', 'task.created']);
    expect(await reflected()).toEqual([
      [1, 'La lista'],
      [2, 'El buscador'],
      [3, 'Los filtros'],
      [4, 'Exportar'],
    ]);
  });

  it('shows on the card, and when it reads the plan, the requirements a part covers (#1355)', async () => {
    // Act
    const card = await ask('plan.add-part', { title: 'El buscador', body: 'Busca por número', dependsOn: [], covers: ['R4'] });

    // Assert
    expect(card.card!.text!.value).toBe('El buscador\n\nBusca por número\n\nNo depende de otra parte.\n\nCubre R4 del spec.');
    expect((await ask('read.plan')).result!.parts).toMatchObject([{ covers: [] }, { covers: [] }, { covers: [] }, { covers: ['R4'] }]);
  });

  it('removes one in the middle, unless another needs it', async () => {
    // Act
    const needed = await ask('plan.remove-part', { part: 2 });
    await ask('plan.edit-part', { part: 3, title: 'Exportar a CSV', dependsOn: [1] });
    const card = await ask('plan.remove-part', { part: 2 });

    // Assert
    expect(needed).toMatchObject({ status: 'refused', card: null });
    expect(needed.error).toContain('depende la parte 3');
    expect(card.card!.notes).toEqual(['Si tiene un issue en el tracker, se cierra sin hacerse.', 'La parte que sigue baja un número.']);
    expect(card.status).toBe('done');
    expect(await parts()).toEqual([
      [1, 'La lista', []],
      [2, 'Exportar a CSV', [1]],
    ]);
    expect(await kinds()).toEqual(['task.updated', 'task.removed', 'task.updated']);
    expect(await reflected()).toEqual([
      [1, 'La lista'],
      [2, 'Exportar a CSV'],
    ]);
  });

  it('leaves a card stale once the plan moved: its number may be another part’s', async () => {
    // Arrange
    const stale = await left('plan.edit-part', { part: 3, title: 'Exportar a CSV' });
    await ask('plan.add-part', { at: 2, title: 'El buscador', body: 'Busca', dependsOn: [] });

    // Act
    const done = await confirm(stale.id);

    // Assert
    expect([done.status, done.view.status]).toEqual([409, 'stale']);
    expect((await parts()).map((p) => p[1])).toEqual(['La lista', 'El buscador', 'Los filtros', 'Exportar']);
  });

  it('doesn’t change one ronin is about to start, or has a run on, also with the card already there', async () => {
    // Arrange
    const target = 14;
    const card = await left('plan.edit-part', { part: 2, title: 'Otros filtros' });

    // Act
    const wrong = await startPart(db!, REPO, target, 1, 'Exportar');
    const right = await startPart(db!, REPO, target, 1, 'Los filtros');
    const starting = await confirm(card.id);
    await partStopped(db!, REPO, target);
    const free = await ask('plan.edit-part', { part: 2, title: 'Otros filtros' });
    await db!
      .insertInto('runs')
      .values({
        run_id: '20261223T100000-implement-slice-14-ab12',
        day: '2026-12-23',
        repo: REPO,
        task_type: 'implement-slice',
        label: 'issue #14',
        work_id: work,
        slice_index: 1,
        account: 'northwind',
        worktree: '/w',
        pid: process.pid,
        started_at: new Date().toISOString(),
      })
      .execute();
    const running = await ask('plan.edit-part', { part: 2, title: 'Otros filtros' });

    // Assert
    expect([wrong, right]).toEqual([false, true]);
    expect(starting).toMatchObject({ status: 409, view: { status: 'stale' } });
    expect(starting.error).toContain('La parte 2 ya empezó');
    expect([free.status, running.status]).toEqual(['done', 'refused']);
  });

  it('tries a failed one again at once, but not on a plan that moved', async () => {
    // Arrange
    const failed = async () => {
      const id = await asked('plan.remove-part', { part: 3 });
      const mark = planMark((await planOfItem(REPO, ITEM))!);
      await moveChatAction(db!, id, ['asking'], 'running', {
        decidedBy: 'ana-dev',
        card: { title: 'Quitar la parte 3', button: 'Quitar la parte', notes: [] },
        headSha: mark,
      });
      await moveChatAction(db!, id, ['running'], 'failed', { error: 'Algo falló' });

      return id;
    };
    const old = await failed();
    const same = await failed();

    // Act
    const done = await retryChatAction(PERSON(), same);
    const moved = await retryChatAction(PERSON(), old);

    // Assert
    expect(done).toMatchObject({ status: 200, view: { status: 'done' } });
    expect(moved.status).toBe(409);
    expect(moved.error).toContain('El plan cambió');
    expect((await parts()).map((p) => p[1])).toEqual(['La lista', 'Los filtros']);
  });

  it('refuses who can’t act in the repository, and a work that ended', async () => {
    // Act
    await db!.updateTable('works').set({ state: 'done' }).execute();
    const ended = await ask('plan.remove-part', { part: 3 });
    acts = false;
    const reader = await ask('plan.remove-part', { part: 3 });

    // Assert
    expect(ended.error).toContain('ya terminó');
    expect(reader.error).toMatch(/^No tienes permiso/);
  });
});
