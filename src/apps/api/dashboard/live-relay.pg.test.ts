import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import type { Access } from '@domains/access/types.js';
import type { LiveSession } from '@domains/previews/live-edit/types.js';
import type { LiveChatView } from './live-relay.js';

// The chat over a preview (#1084), as its process asks for it: the
// conversation of the preview's PR and nothing else, the dashboard's own.
// Invented data: issue 12 has the open PR 51; 13 is another issue.

const REPO = 'northwind/shoppingcart';
const launched: unknown[] = [];
let db: Db | null = null;

vi.mock('@platform/db/db.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/db/db.js')>()),
  getDb: () => db,
}));
vi.mock('@platform/config/repos.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/repos.js')>()),
  loadRepos: async () => [{ productRepo: REPO }],
}));
vi.mock('@platform/workers/worker-launch.js', () => ({ launchWorker: (_name: string, request: unknown) => launched.push(request) }));
vi.mock('@apps/api/dashboard/items/service.js', () => ({
  itemRef: async (access: Access, id: string) => {
    const match = /^northwind\/shoppingcart#(\d+)$/.exec(id);
    if (!match || !access.repos.some((r) => r.repo === REPO)) return null;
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
vi.mock('@domains/review/companion/launch.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/review/companion/launch.js')>()),
  ensureCompanion: async () => {},
}));

const { liveRelayRoutes } = await import('./live-relay.js');
const { openConversation, addMessage } = await import('@domains/chat/store.js');
const { createSession, addMessage: addSpecMessage } = await import('@domains/spec/store.js');

const member = (acciones = true): Access => ({
  admin: false,
  repos: [{ repo: REPO, role: 'todo', perms: { notas: true, aprobar: true, acciones, desplegar: false } }],
});
const LIVE = { id: 'vivo1', repo: REPO, prNumber: 51, owner: 'ronin' } as LiveSession;
// The session the process asks for: one brought up before #1084 says nobody.
let live = LIVE;

const call = (path: string, init?: RequestInit, login = 'ana-dev', access = member()) =>
  liveRelayRoutes().request(path, init, { session: { login, token: 't' }, access, live } as never);
const json = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
let sent = 0;
const write = (fields: Record<string, string>, login?: string, access?: Access) =>
  call('/chat/messages', json({ clientId: `m${++sent}`, text: 'Que el botón diga «Pagar»', mode: 'change', refs: '[]', ...fields }), login, access);
const read = async (login?: string, access?: Access) => (await (await call('/chat', undefined, login, access)).json()) as LiveChatView;

describe.skipIf(!TEST_DATABASE_URL)("the preview's chat, through its process", () => {
  let drop: () => Promise<void>;

  beforeAll(async () => {
    const made = await testDb();
    db = made.db;
    drop = made.drop;
  });

  afterAll(async () => drop());

  beforeEach(async () => {
    launched.length = 0;
    live = LIVE;
    await db!.deleteFrom('pr_changes').execute();
    await db!.deleteFrom('conversations').execute();
    await db!.deleteFrom('spec_sessions').execute();
  });

  it("writes in the conversation of the issue and its PR, whatever item or conversation came, and reads it as the dashboard's", async () => {
    // Arrange
    const other = await openConversation(db!, REPO, { item: `${REPO}#13`, kind: 'issue', related: [] });
    const preview = { kind: 'preview', page: '/pedidos', element: { label: '<button> «Pagar»' } };

    // Act
    const answer = await write({ item: `${REPO}#13`, conversation: other.id, refs: JSON.stringify([preview]) });
    const view = await read();

    // Assert
    expect(answer.status).toBe(201);
    expect(view.messages).toHaveLength(1);
    expect(view.messages[0]).toMatchObject({ login: 'ana-dev', mode: 'change', refs: [preview] });
    expect(view.live).toMatchObject({ item: `${REPO}#51`, edits: true, held: null, unsent: { count: 0, by: null }, cards: ['preview', 'preview-stop'] });
    const items = await db!.selectFrom('conversation_items').select(['item', 'conversation_id']).where('conversation_id', '=', view.id!).execute();
    expect(items.map((i) => i.item).sort()).toEqual([`${REPO}#12`, `${REPO}#51`]);
  });

  it("shows what was said in the issue's spec with the rest, and what's written here stays in the chat", async () => {
    // Arrange
    const session = await createSession(db!, {
      repo: REPO,
      issue: '12',
      issueNumber: 12,
      issueKey: `${REPO}#12`,
      workId: null,
      item: `${REPO}#12`,
      appName: null,
      requestedBy: 'luis-qa',
      branch: 'ronin/12/spec',
      specDir: 'docs/ronin/specs/2026-12-01-carrito',
    });
    await addSpecMessage(db!, session, { author: 'luis-qa', text: 'El botón lleva el total', status: 'done' });

    // Act
    await write({});
    const view = await read();
    const inSpec = await db!.selectFrom('spec_messages').select('n').where('session_id', '=', session.id).execute();

    // Assert
    expect(view.messages.map((m) => [m.login, m.text])).toEqual([
      ['luis-qa', 'El botón lleva el total'],
      ['ana-dev', 'Que el botón diga «Pagar»'],
    ]);
    expect(inSpec).toHaveLength(1);
  });

  it('lets only who could change the branch do it: someone else with changes not sent asks, and who has no actions reads', async () => {
    // Arrange
    const conversation = await openConversation(db!, REPO, { item: `${REPO}#12`, kind: 'issue', related: [`${REPO}#51`] });
    const { n } = await addMessage(db!, conversation, { kind: 'person', author: 'luis-qa', text: 'Más grande', status: 'done', mode: 'change' });
    await db!
      .insertInto('pr_changes')
      .values({
        repo: REPO,
        pr: 51,
        head_sha: 'abc123',
        request: 'Más grande',
        status: 'done',
        asked_by: 'luis-qa',
        conversation_id: conversation.id,
        message_n: n,
      })
      .execute();

    // Act
    const changing = await write({});
    const asking = await write({ mode: 'ask', text: '¿Qué cambió?' });
    const reader = await write({ mode: 'ask' }, 'eva', member(false));
    const mine = await read();
    const theirs = await read('eva', member(false));

    // Assert
    expect([changing.status, asking.status, reader.status]).toEqual([409, 201, 403]);
    expect(((await changing.json()) as { error: string }).error).toContain('luis-qa tiene cambios sin enviar');
    expect(mine.live).toMatchObject({ edits: false, unsent: { count: 1, by: 'luis-qa' } });
    expect(mine.live.held).toContain('luis-qa');
    expect([theirs.canWrite, theirs.live.edits, theirs.live.held]).toEqual([false, false, null]);
  });

  it('lets only who brought the preview up change it from there: anyone else asks, and Cambiar is refused with whose it is', async () => {
    // Arrange
    live = { ...LIVE, owner: 'Ana-Dev' };

    // Act
    const owner = await write({});
    const other = await write({}, 'luis-qa');
    const asking = await write({ mode: 'ask', text: '¿Qué cambió?' }, 'luis-qa');
    const ownerView = await read();
    const otherView = await read('luis-qa');

    // Assert
    expect([owner.status, other.status, asking.status]).toEqual([201, 409, 201]);
    expect(((await other.json()) as { error: string }).error).toBe('La preview es de Ana-Dev: desde aquí, solo esa persona pide cambios.');
    expect(ownerView.live).toMatchObject({ owner: 'Ana-Dev', edits: true });
    expect(otherView.live).toMatchObject({ owner: 'Ana-Dev', edits: false, held: null });
    expect(otherView.canWrite).toBe(true);
    expect(otherView.messages.map((m) => [m.login, m.mode])).toEqual([
      ['ana-dev', 'change'],
      ['luis-qa', 'ask'],
    ]);
  });

  it('leaves Cambiar to anyone who could change the branch when the preview says nobody brought it up', async () => {
    // Act
    const changing = await write({}, 'luis-qa');
    const view = await read('luis-qa');

    // Assert
    expect(changing.status).toBe(201);
    expect(view.live).toMatchObject({ owner: null, edits: true });
  });

  it("confirms only the preview's own cards, of its conversation", async () => {
    // Arrange
    await write({ mode: 'ask', text: 'Hola' });
    const conversation = (await read()).id!;
    const other = await openConversation(db!, REPO, { item: `${REPO}#13`, kind: 'issue', related: [] });
    const card = async (action: string, conversationId = conversation) =>
      (
        await db!
          .insertInto('chat_actions')
          .values({
            conversation_id: conversationId,
            repo: REPO,
            item: `${REPO}#51`,
            name: action,
            action,
            asked_by: 'ana-dev',
            status: 'pending',
            card: JSON.stringify({ title: action, button: action, notes: [] }),
          })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;
    const merge = await card('merge');
    const elsewhere = await card('preview-stop', other.id);
    const stop = await card('preview-stop');

    // Act
    const answers = await Promise.all([
      call(`/chat/actions/${merge}/confirm`, json({})),
      call(`/chat/actions/${elsewhere}/cancel`, json({})),
      call(`/chat/actions/${stop}/cancel`, json({})),
    ]);

    // Assert
    expect(answers.map((r) => r.status)).toEqual([403, 404, 200]);
    expect(((await answers[0]!.json()) as { error: string }).error).toBe('Esta tarjeta se confirma en el tablero.');
  });

  it('stops and marks as read only its own conversation, and sends only changes there are', async () => {
    // Arrange
    await write({ mode: 'ask', text: 'Hola' });
    const other = await openConversation(db!, REPO, { item: `${REPO}#13`, kind: 'issue', related: [] });

    // Act
    const stopped = await call(`/chat/${other.id}/stop`, json({}));
    const readThere = await call(`/chat/${other.id}/read`, json({ n: 1 }));
    const sending = await call('/changes/send', json({}));
    const reader = await call('/changes/discard', json({}), 'eva', member(false));

    // Assert
    expect([stopped.status, readThere.status, sending.status, reader.status]).toEqual([404, 404, 409, 403]);
    expect(((await sending.json()) as { error: string }).error).toBe('No hay cambios sin enviar.');
  });
});
