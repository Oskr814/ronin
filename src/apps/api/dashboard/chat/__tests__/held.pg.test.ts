import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'kysely';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import type { Access } from '@domains/access/types.js';
import { addMessage, openConversation } from '@domains/chat/store.js';
import { askChatAction, getChatAction, type ChatAction } from '@domains/chat/actions/store.js';
import { startChatChange } from '@domains/review/companion/chat-changes.js';

// An answer about what Cambiar changed waits for the changes to be sent
// (#1080, `after: 'send'`): it goes out then with the commit sent, into the
// person's pending review, or published at once with its Publicar card
// (#1334), and is cancelled if they're discarded. On a real database; invented PR.

const REPO = 'northwind/shoppingcart';
const PR = 27;
const ITEM = `${REPO}#${PR}`;
const SENT = 'c'.repeat(40);
let db: Db | null = null;

vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('@platform/db/db.js')>()), getDb: () => db }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
vi.mock('@platform/config/repos.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/config/repos.js')>()),
  loadRepos: async () => [{ productRepo: 'northwind/shoppingcart' }],
}));

const page = vi.hoisted(() => ({ pending: null as object | null }));
vi.mock('@domains/access/team.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/access/team.js')>()),
  teamAccess: async (): Promise<Access> => ({
    admin: false,
    repos: [{ repo: 'northwind/shoppingcart', role: 'todo', perms: { notas: true, aprobar: true, acciones: true, desplegar: false } }],
  }),
}));
vi.mock('@apps/api/dashboard/items/service.js', () => {
  const entry = { productRepo: 'northwind/shoppingcart' };
  const threads = [
    {
      id: 'thread:T1',
      path: 'src/cart.ts',
      line: 12,
      isResolved: false,
      comments: [{ id: 'review-comment:7', author: 'luis-qa', body: 'Falta validar el total.', url: 'https://example.test/pr/27#r7' }],
    },
    {
      id: 'thread:T2',
      path: 'src/tax.ts',
      line: 4,
      isResolved: false,
      comments: [{ id: 'review-comment:8', author: 'luis-qa', body: '¿Por qué 21?', url: 'https://example.test/pr/27#r8' }],
    },
  ];
  const pr = { number: 27, comments: [], reviews: [] };

  return {
    itemContext: async () => ({ entry, ref: { kind: 'pr', number: 27, issue: 12 }, gh: undefined, detail: { pr } }),
    filesContext: async () => ({ entry, prNumber: 27, files: { headSha: 'a'.repeat(40), threads } }),
    offeredTo: async () => ({
      actions: [{ id: 'reply-comment', label: 'Publicar', place: 'thread', confirm: true, command: 'responder', help: 'Las respuestas salen a tu nombre.' }],
      why: () => 'La página no lo ofrece ahora.',
    }),
  };
});
vi.mock('@apps/api/dashboard/items/files.js', () => ({ knownPending: async () => page.pending }));
const acts = vi.hoisted(() => ({ decideFor: vi.fn(), itemActionFor: vi.fn(), filesActionFor: vi.fn(async () => ({ ok: true })) }));
vi.mock('@apps/api/dashboard/items/service/acts.js', () => acts);

const { takeChatAction } = await import('../actions/take.js');
const { releaseHeld, DROPPED } = await import('../actions/held.js');
const { chatActionView } = await import('../actions/view.js');
const { chatRoutes } = await import('../routes.js');
const { startChatActionListener } = await import('../actions/listener.js');

describe.skipIf(!TEST_DATABASE_URL)('answers held till the changes are sent (#1080)', () => {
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
    page.pending = null;
    n++;
    await db!.deleteFrom('pr_changes').execute();
    await db!.deleteFrom('pr_change_actions').execute();
    const opened = await openConversation(db!, REPO, { item: `${REPO}#${3000 + n}`, kind: 'change', related: [] });
    conversation = opened.id;
    message = (await addMessage(db!, opened, { kind: 'person', author: 'persona', text: 'Corrígelo y respóndele', status: 'taken', mode: 'change' })).n;
  });

  // A change of this conversation, being made in its turn.
  const changed = () =>
    startChatChange(db!, { repo: REPO, pr: PR, headSha: 'a'.repeat(40), request: 'Valida el total', by: 'persona', conversation, n: message });

  const setChanges = (status: string) => db!.updateTable('pr_changes').set({ status }).where('conversation_id', '=', conversation).execute();

  // What the companion leaves once it pushed them: the PR's head on GitHub.
  const sentAs = (sha: string) =>
    db!
      .insertInto('pr_change_actions')
      .values({ repo: REPO, pr: PR, action: 'send', status: 'done', result: sha, asked_by: 'persona', done_at: sql<string>`now() + interval '1 second'` })
      .execute();

  async function asked(after?: 'send', replies: object[] = [{ comment: 'review-comment:7', text: 'Listo: ahora valida el total.' }]): Promise<ChatAction> {
    const row = await askChatAction(db!, {
      conversationId: conversation,
      messageN: message,
      repo: REPO,
      item: ITEM,
      name: 'comment.reply',
      action: 'reply-comment',
      input: { replies, ...(after ? { after } : {}) },
      askedBy: 'persona',
    });
    await takeChatAction(row.id);

    return (await getChatAction(db!, row.id))!;
  }

  const now = async (row: ChatAction) => (await getChatAction(db!, row.id))!;
  const given = () => acts.filesActionFor.mock.calls.map((call) => (call as unknown[])[2]);

  it('holds the answer with a card that says when it goes, and publishes nothing', async () => {
    // Arrange
    await changed();

    // Act
    const row = await asked('send');

    // Assert
    expect(row.status).toBe('held');
    expect(row.card?.text?.value).toContain('Listo: ahora valida el total.');
    expect(chatActionView(row, 'persona')).toMatchObject({ status: 'held', outcome: 'Sale cuando se envíen los cambios.', canConfirm: false });
    expect(acts.filesActionFor).not.toHaveBeenCalled();
  });

  it('refuses to hold an answer when the conversation has no changes to send', async () => {
    // Act
    const row = await asked('send');

    // Assert
    expect(row.status).toBe('refused');
    expect(row.error).toMatch(/no tiene cambios sin enviar/);
  });

  it('keeps it held while the changes wait, are kept apart, or are sent without their commit yet', async () => {
    // Arrange
    await changed();
    const row = await asked('send');

    // Act
    await setChanges('done');
    await releaseHeld(REPO);
    const waiting = (await now(row)).status;
    await setChanges('kept');
    await releaseHeld(REPO);
    const kept = (await now(row)).status;
    await setChanges('sent');
    await releaseHeld(REPO);
    const unpushed = (await now(row)).status;

    // Assert
    expect([waiting, kept, unpushed]).toEqual(['held', 'held', 'held']);
    expect(acts.filesActionFor).not.toHaveBeenCalled();
  });

  it("goes into the person's pending review once the changes are sent, with the commit sent", async () => {
    // Arrange
    await changed();
    const row = await asked('send');
    page.pending = { ref: { id: 'PRR_1' }, threads: [] };

    // Act
    await setChanges('sent');
    await sentAs(SENT);
    await releaseHeld(REPO);

    // Assert
    expect(await now(row)).toMatchObject({ status: 'done', input: { commit: SENT } });
    expect(given()).toEqual([{ action: 'reply', commentId: 'review-comment:7', text: `Listo: ahora valida el total.\n\nCommit: ${SENT}`, review: true }]);
  });

  it('puts the commit only in the answer about the change when it is marked (#1121)', async () => {
    // Arrange
    await changed();
    const row = await asked('send', [
      { comment: 'review-comment:7', text: 'Listo: ahora valida el total.', change: true },
      { comment: 'review-comment:8', text: 'Es el IVA del país.' },
    ]);
    page.pending = { ref: { id: 'PRR_1' }, threads: [] };

    // Act
    await setChanges('sent');
    await sentAs(SENT);
    await releaseHeld(REPO);

    // Assert
    expect((await now(row)).status).toBe('done');
    expect(given()).toEqual([
      { action: 'reply', commentId: 'review-comment:7', text: `Listo: ahora valida el total.\n\nCommit: ${SENT}`, review: true },
      { action: 'reply', commentId: 'review-comment:8', text: 'Es el IVA del país.', review: true },
    ]);
  });

  it('publishes it at once with the commit once sent, without a pending review, and leaves its Publicar card', async () => {
    // Arrange
    await changed();
    const row = await asked('send');

    // Act
    await setChanges('sent');
    await sentAs(SENT);
    await releaseHeld();

    // Assert
    const left = await now(row);
    expect(left).toMatchObject({ status: 'done', decidedBy: 'persona' });
    expect(left.card).toMatchObject({ button: 'Publicar', text: { value: `**luis-qa · cart.ts:12**\n\nListo: ahora valida el total.\n\nCommit: ${SENT}` } });
    expect(given()).toEqual([{ action: 'reply', commentId: 'review-comment:7', text: `Listo: ahora valida el total.\n\nCommit: ${SENT}`, review: false }]);
  });

  it('cancels it, saying why, when the changes are discarded', async () => {
    // Arrange
    await changed();
    const row = await asked('send');

    // Act
    await setChanges('discarded');
    await releaseHeld(REPO);

    // Assert
    expect(await now(row)).toMatchObject({ status: 'cancelled', error: DROPPED });
    expect(chatActionView(await now(row), 'persona').outcome).toBe(DROPPED);
    expect(acts.filesActionFor).not.toHaveBeenCalled();
  });

  it('lets who asked for it cancel it while it waits, and then it never goes out', async () => {
    // Arrange
    await changed();
    const row = await asked('send');

    // Act
    const res = await chatRoutes().request(`/actions/${row.id}/cancel`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }, {
      session: { login: 'persona', token: 't' },
      access: { admin: false, repos: [{ repo: REPO, role: 'todo', perms: { notas: true, aprobar: true, acciones: true, desplegar: false } }] },
    } as never);
    await setChanges('sent');
    await sentAs(SENT);
    await releaseHeld(REPO);

    // Assert
    expect(res.status).toBe(200);
    expect((await now(row)).status).toBe('cancelled');
    expect(acts.filesActionFor).not.toHaveBeenCalled();
  });

  it("lets it go when the bus says the PR's changes moved, whichever page sent them", async () => {
    // Arrange
    await changed();
    const row = await asked('send');
    const heard: Array<(event: Record<string, unknown>) => void> = [];
    const hub = { subscribe: (fn: (event: Record<string, unknown>) => void) => (heard.push(fn), () => {}) };
    const stop = await startChatActionListener(hub as never);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const before = (await now(row)).status;

    // Act
    await setChanges('sent');
    await sentAs(SENT);
    for (const fn of heard) fn({ type: 'pr-changes', repo: REPO, number: PR });

    // Assert
    expect(before).toBe('held');
    await vi.waitFor(async () => expect((await now(row)).status).toBe('done'));
    stop();
  });

  it('answers at once, as before, without after', async () => {
    // Arrange
    await changed();
    page.pending = { ref: { id: 'PRR_1' }, threads: [] };

    // Act
    const row = await asked();

    // Assert
    expect(row.status).toBe('done');
    expect(given()).toEqual([{ action: 'reply', commentId: 'review-comment:7', text: 'Listo: ahora valida el total.', review: true }]);
  });
});
