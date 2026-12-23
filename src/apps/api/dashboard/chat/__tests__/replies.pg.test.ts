import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import type { Access } from '@domains/access/types.js';
import { addMessage, openConversation } from '@domains/chat/store.js';
import { askChatAction, getChatAction, type ChatAction } from '@domains/chat/actions/store.js';

// Answering the comments of a PR from the chat (#1080), on a real database:
// into the person's pending review, with no card, or published at once with
// its Publicar card (#1334); a general comment or a review's text, with a new
// comment that links it. Invented PR.

const REPO = 'northwind/shoppingcart';
const ITEM = `${REPO}#27`;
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
      comments: [{ id: 'review-comment:7', author: 'luis-qa', body: 'Falta el test.', url: 'https://example.test/pr/27#r7' }],
    },
  ];
  const pr = {
    number: 27,
    comments: [{ id: '31', author: 'ana-qa', body: 'Falta el changelog.', url: 'https://example.test/pr/27#issuecomment-31' }],
    reviews: [{ id: 'review:5', author: 'eva-dev', body: 'Revisa los nombres.', state: 'COMMENTED', submittedAt: '2026-12-01T00:00:00Z' }],
  };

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
const acts = vi.hoisted(() => ({
  decideFor: vi.fn(),
  itemActionFor: vi.fn(),
  filesActionFor: vi.fn(async (_p: unknown, _id: string, given: Record<string, unknown>) =>
    given.action === 'general' ? { id: '40', url: 'https://example.test/pr/27#issuecomment-40' } : { ok: true },
  ),
}));
vi.mock('@apps/api/dashboard/items/service/acts.js', () => acts);

const { takeChatAction } = await import('../actions/take.js');
const { chatActionView } = await import('../actions/view.js');

describe.skipIf(!TEST_DATABASE_URL)('answering comments from the chat (#1080)', () => {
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
    const opened = await openConversation(db!, REPO, { item: `${REPO}#${2000 + n}`, kind: 'change', related: [] });
    conversation = opened.id;
    message = (await addMessage(db!, opened, { kind: 'person', author: 'persona', text: 'Respóndelos', status: 'taken' })).n;
  });

  async function asked(replies: Array<{ comment: string; text: string }>): Promise<ChatAction> {
    const row = await askChatAction(db!, {
      conversationId: conversation,
      messageN: message,
      repo: REPO,
      item: ITEM,
      name: 'comment.reply',
      action: 'reply-comment',
      input: { replies },
      askedBy: 'persona',
    });
    await takeChatAction(row.id);

    return (await getChatAction(db!, row.id))!;
  }

  const given = () => acts.filesActionFor.mock.calls.map((call) => call[2]);

  it("adds a thread's answers to the person's pending review at once, with no card", async () => {
    // Arrange
    page.pending = { ref: { id: 'PRR_1' }, threads: [] };

    // Act
    const row = await asked([{ comment: 'review-comment:7', text: 'Lo agrego en este pull request.' }]);

    // Assert
    expect(row).toMatchObject({ status: 'done', card: null, decidedBy: 'persona' });
    expect(given()).toEqual([{ action: 'reply', commentId: 'review-comment:7', text: 'Lo agrego en este pull request.', review: true }]);
  });

  it('publishes them at once as who asked, and leaves a Publicar card with every answer under who and where', async () => {
    // Act
    const row = await asked([
      { comment: 'review-comment:7', text: 'Lo agrego.' },
      { comment: '31', text: 'No aplica: el changelog lo arma el release.' },
    ]);

    // Assert
    expect(row).toMatchObject({ status: 'done', decidedBy: 'persona' });
    expect(row.card).toEqual({
      title: 'Responder en el pull request #27',
      button: 'Publicar',
      text: {
        label: 'Respuestas',
        value: '**luis-qa · cart.ts:12**\n\nLo agrego.\n\n---\n\n**ana-qa · comentario general**\n\nNo aplica: el changelog lo arma el release.',
      },
      notes: ['Las respuestas salen a tu nombre.'],
    });
    expect(acts.filesActionFor).toHaveBeenCalledTimes(2);
    expect(acts.filesActionFor.mock.calls.every((call) => (call[0] as { session: { login: string } }).session.login === 'persona')).toBe(true);
  });

  it('publishes them in the thread, and a general comment or a review with a new comment that links it', async () => {
    // Act
    const row = await asked([
      { comment: 'review-comment:7', text: 'Lo agrego.' },
      { comment: '31', text: 'No aplica.' },
      { comment: 'review:5', text: 'Los cambié.' },
    ]);

    // Assert
    expect(chatActionView(row, 'persona')).toMatchObject({ status: 'done', url: 'https://example.test/pr/27#issuecomment-40' });
    expect(given()).toEqual([
      { action: 'reply', commentId: 'review-comment:7', text: 'Lo agrego.', review: false },
      { action: 'general', text: 'En respuesta a [el comentario de ana-qa](https://example.test/pr/27#issuecomment-31):\n\nNo aplica.' },
      { action: 'general', text: 'En respuesta a la review de eva-dev:\n\nLos cambié.' },
    ]);
  });

  it('publishes them at once with a card when one of them has no thread, even with a pending review', async () => {
    // Arrange
    page.pending = { ref: { id: 'PRR_1' }, threads: [] };

    // Act
    const row = await asked([
      { comment: 'review-comment:7', text: 'Lo agrego.' },
      { comment: '31', text: 'No aplica.' },
    ]);

    // Assert
    expect(row).toMatchObject({ status: 'done', card: expect.objectContaining({ button: 'Publicar' }) });
    // The thread's answer still goes into the pending review; the general one goes out.
    expect(given()).toEqual([
      { action: 'reply', commentId: 'review-comment:7', text: 'Lo agrego.', review: true },
      { action: 'general', text: 'En respuesta a [el comentario de ana-qa](https://example.test/pr/27#issuecomment-31):\n\nNo aplica.' },
    ]);
  });

  it('refuses a comment that is not of the PR, and answers none', async () => {
    // Act
    const row = await asked([
      { comment: 'review-comment:7', text: 'Lo agrego.' },
      { comment: '999', text: 'Hola.' },
    ]);

    // Assert
    expect(row).toMatchObject({ status: 'refused', error: 'El comentario 999 no es de este pull request.' });
    expect(acts.filesActionFor).not.toHaveBeenCalled();
  });
});
