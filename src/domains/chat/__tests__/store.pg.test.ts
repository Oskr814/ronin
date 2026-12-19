import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { changingSchema, TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import {
  addMessage,
  claimStart,
  ensureSession,
  failWorking,
  findConversation,
  getConversation,
  getSession,
  hasQueued,
  listHistory,
  listMessages,
  markRead,
  moveToEnd,
  openConversation,
  requeue,
  startConversation,
  takeQueued,
  titleOf,
  unreadFor,
  updateMessage,
  updateSession,
  workingOn,
} from '../store.js';
import type { ItemPlace } from '../types.js';

const REPO = 'northwind/shoppingcart';
const issue = (n: number, ...prs: number[]): ItemPlace => ({ item: `${REPO}#${n}`, kind: 'issue', related: prs.map((p) => `${REPO}#${p}`) });
const change = (n: number, of?: number): ItemPlace => ({ item: `${REPO}#${n}`, kind: 'change', related: of === undefined ? [] : [`${REPO}#${of}`] });
const said = (author: string, text: string) => ({ kind: 'person' as const, author, text, status: 'queued' as const });

describe.skipIf(!TEST_DATABASE_URL)('what the chat keeps', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let workspaceId: string;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
    workspaceId = (
      await db
        .insertInto('workspaces')
        .values({ slug: 'tienda', name: 'Tienda', issues_connection_id: null, code_connection_id: null, issues_scope: '{}', default_agent_connection_id: null })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
  });

  afterAll(async () => {
    await drop();
  });

  describe('the conversation of an item', () => {
    it('is one for an issue and its PR, whichever is written in first', async () => {
      // Act
      const fromIssue = await openConversation(db, REPO, issue(1, 2));
      const itsPr = await openConversation(db, REPO, change(2, 1));
      const fromPr = await openConversation(db, REPO, change(4, 3));
      const itsIssue = await findConversation(db, issue(3, 4));

      // Assert
      expect(itsPr.id).toBe(fromIssue.id);
      expect(itsPr.items.sort()).toEqual([`${REPO}#1`, `${REPO}#2`]);
      expect(itsIssue?.id).toBe(fromPr.id);
    });

    it('is none until someone writes', async () => {
      expect(await findConversation(db, issue(99))).toBeNull();
    });

    it('stays the one a PR had when its issue is linked later', async () => {
      // Arrange
      const before = await openConversation(db, REPO, change(11));

      // Act
      const linked = await findConversation(db, issue(10, 11));

      // Assert
      expect(linked?.id).toBe(before.id);
    });

    it('is not mixed when both had one, nor taken from another issue', async () => {
      // Arrange
      const ofPr = await openConversation(db, REPO, change(21));
      const ofIssue = await openConversation(db, REPO, issue(20));
      const another = await openConversation(db, REPO, change(23, 22));

      // Act
      const pr = await findConversation(db, change(21, 20));
      const own = await findConversation(db, issue(20, 21));
      const moved = await findConversation(db, issue(24, 23));

      // Assert
      expect(pr?.id).toBe(ofPr.id);
      expect(own?.id).toBe(ofIssue.id);
      expect(another.items).toContain(`${REPO}#22`);
      expect(moved).toBeNull();
    });

    it('still opens from a PR that no longer says its issue', async () => {
      // Arrange
      const conversation = await openConversation(db, REPO, issue(30, 31));
      await findConversation(db, change(31, 30));

      // Act
      const later = await findConversation(db, change(31));

      // Assert
      expect(later?.id).toBe(conversation.id);
    });

    it('is the same for several people who write first at once', async () => {
      // Act
      const opened = await Promise.all([
        openConversation(db, REPO, issue(40, 41)),
        openConversation(db, REPO, change(41, 40)),
        openConversation(db, REPO, issue(40, 41)),
      ]);

      // Assert
      expect(new Set(opened.map((c) => c.id)).size).toBe(1);
    });
  });

  describe('its messages', () => {
    it('are numbered in order, also when written at once', async () => {
      // Arrange
      const c = await openConversation(db, REPO, issue(50));

      // Act
      await Promise.all(['a', 'b', 'c', 'd'].map((text) => addMessage(db, c, said('ana-dev', text))));
      const { messages } = await listMessages(db, c.id, 'ana-dev');

      // Assert
      expect(messages.map((m) => m.n)).toEqual([1, 2, 3, 4]);
    });

    it('are written once for each id the page gave them', async () => {
      // Arrange
      const c = await openConversation(db, REPO, issue(51));

      // Act
      const first = await addMessage(db, c, { ...said('ana-dev', 'Hola'), clientId: 'm-1' });
      const again = await addMessage(db, c, { ...said('ana-dev', 'Hola'), clientId: 'm-1' });

      // Assert
      expect(first).toEqual({ n: 1, repeated: false });
      expect(again).toEqual({ n: 1, repeated: true });
      expect((await listMessages(db, c.id, 'ana-dev')).messages).toHaveLength(1);
    });

    it('come by pages, without what is only for someone else', async () => {
      // Arrange
      const c = await openConversation(db, REPO, issue(52));
      for (const text of ['1', '2', '3']) await addMessage(db, c, said('ana-dev', text));
      await addMessage(db, c, { kind: 'system', text: 'Contexto nuevo', status: 'notice', event: { code: 'fresh' }, visibleTo: 'ana-dev' });

      // Act
      const luis = await listMessages(db, c.id, 'luis-qa', { limit: 2 });
      const before = await listMessages(db, c.id, 'luis-qa', { limit: 2, before: luis.messages[0]!.n });
      const ana = await listMessages(db, c.id, 'ana-dev');

      // Assert
      expect(luis).toMatchObject({ messages: [{ text: '2' }, { text: '3' }], more: true });
      expect(before).toMatchObject({ messages: [{ text: '1' }], more: false });
      expect(ana.messages.at(-1)).toMatchObject({ text: 'Contexto nuevo', event: { code: 'fresh' } });
    });

    it("go to their author's session, and back to the queue when its process is cut", async () => {
      // Arrange
      const c = await openConversation(db, REPO, issue(53));
      await addMessage(db, c, said('ana-dev', 'De Ana'));
      await addMessage(db, c, said('luis-qa', 'De Luis'));

      // Act
      const taken = await takeQueued(db, c.id, 'ana-dev');
      const { n } = await addMessage(db, c, { kind: 'ronin', sessionLogin: 'ana-dev', replyTo: taken[0]!.n, text: '', status: 'working' });
      const working = [await workingOn(db, c.id, 'ana-dev'), await workingOn(db, c.id, 'luis-qa')];
      const nothingNew = await takeQueued(db, c.id, 'ana-dev');
      await failWorking(db, c.id, 'ana-dev');
      const retaken = await takeQueued(db, c.id, 'ana-dev', { retake: true });
      await requeue(db, c.id, [retaken[0]!.n]);

      // Assert
      expect(taken.map((m) => m.text)).toEqual(['De Ana']);
      expect(working).toEqual([n, null]);
      expect(nothingNew).toEqual([]);
      expect(retaken.map((m) => m.text)).toEqual(['De Ana']);
      const { messages } = await listMessages(db, c.id, 'ana-dev');
      expect(messages.map((m) => m.status)).toEqual(['queued', 'queued', 'failed']);
      expect(await hasQueued(db, c.id, 'luis-qa')).toBe(true);
    });
  });

  describe("each person's session", () => {
    it('is their own, with what they chose', async () => {
      // Arrange
      const c = await openConversation(db, REPO, issue(60));
      await ensureSession(db, c.id, 'ana-dev');
      await ensureSession(db, c.id, 'luis-qa');

      // Act
      await updateSession(db, c, 'ana-dev', { mode: 'change', model: 'opus', waiting: { text: 'Espera a que termine la corrida' } });
      await updateSession(db, c, 'ana-dev', { model: null });

      // Assert
      expect(await getSession(db, c.id, 'ana-dev')).toMatchObject({ mode: 'change', model: null, waiting: { text: 'Espera a que termine la corrida' } });
      expect(await getSession(db, c.id, 'luis-qa')).toMatchObject({ mode: 'ask', model: null, waiting: null, status: 'idle' });
    });

    it('starts one process, also when two ask at once', async () => {
      // Arrange
      const c = await openConversation(db, REPO, issue(61));
      await ensureSession(db, c.id, 'ana-dev');

      // Act
      const idle = await Promise.all([claimStart(db, c, 'ana-dev', { status: 'idle' }), claimStart(db, c, 'ana-dev', { status: 'idle' })]);
      await updateSession(db, c, 'ana-dev', { status: 'open', pid: 4321 });
      const otherPid = await claimStart(db, c, 'ana-dev', { status: 'open', pid: 1 });
      const gone = await claimStart(db, c, 'ana-dev', { status: 'open', pid: 4321 });

      // Assert
      expect(idle.sort()).toEqual([false, true]);
      expect(otherPid).toBe(false);
      expect(gone).toBe(true);
    });

    it('says what is new: what others wrote and what ronin finished answering', async () => {
      // Arrange
      const c = await openConversation(db, REPO, issue(62));
      const unread = async () => [await unreadFor(db, c.id, 'ana-dev'), await unreadFor(db, c.id, 'luis-qa')];
      await addMessage(db, c, said('ana-dev', 'Hola'));
      const { n } = await addMessage(db, c, { kind: 'ronin', sessionLogin: 'ana-dev', text: '', status: 'working' });

      // Act
      const asked = await unread();
      await markRead(db, c, 'ana-dev', n);
      await markRead(db, c, 'luis-qa', n);
      const opened = await unread();
      await updateMessage(db, c, n, { text: 'Listo', status: 'done' });
      const answered = await unread();
      await markRead(db, c, 'ana-dev', 999);
      await markRead(db, c, 'ana-dev', 1);
      const read = await unread();

      // Assert
      expect(asked).toEqual([false, true]);
      expect(opened).toEqual([false, false]);
      expect(answered).toEqual([true, true]);
      expect(read).toEqual([false, true]);
      expect((await getSession(db, c.id, 'ana-dev'))?.readN).toBe(n);
    });
  });

  describe("a person's own conversations", () => {
    it('are listed to them alone, the last used first', async () => {
      // Arrange
      const own = { workspaceId, owner: 'ana-dev', repo: REPO };
      const first = await startConversation(db, { ...own, text: '¿Cómo se calcula el envío?\nCon detalle' });
      const second = await startConversation(db, { ...own, text: 'Otra' });
      await startConversation(db, { ...own, owner: 'luis-qa', text: 'De Luis' });
      await addMessage(db, second, said('ana-dev', 'Otra'));
      await addMessage(db, first, said('ana-dev', 'Sigue'));

      // Act
      const all = await listHistory(db, workspaceId, 'ana-dev');
      const page = await listHistory(db, workspaceId, 'ana-dev', { limit: 1 });
      const next = await listHistory(db, workspaceId, 'ana-dev', { limit: 1, before: page.conversations[0]!.id });

      // Assert
      expect(all.conversations.map((c) => c.title)).toEqual(['¿Cómo se calcula el envío?', 'Otra']);
      expect(page).toMatchObject({ conversations: [{ id: first.id, unread: false }], more: true });
      expect(next).toMatchObject({ conversations: [{ id: second.id }], more: false });
    });

    it('always say whose they are: the database refuses one that does not', async () => {
      // Arrange
      const orphan = () => db.insertInto('conversations').values({ kind: 'workspace', workspace_id: workspaceId, repo: REPO }).execute();
      const owned = () => db.insertInto('conversations').values({ kind: 'item', repo: REPO, owner: 'ana-dev' }).execute();

      // Act and Assert
      await expect(orphan()).rejects.toThrow(/conversations_kind/);
      await expect(owned()).rejects.toThrow(/conversations_kind/);
    });

    it('take their title from the first line, cut short', () => {
      expect(titleOf('  Hola   a todos \nmás')).toBe('Hola a todos');
      expect(titleOf('a'.repeat(200))).toHaveLength(80);
      expect(titleOf(' \n ')).toBeNull();
    });
  });

  it('moves an answer to the end, after what it read, with the change made from it', async () => {
    // Arrange
    const conversation = await openConversation(db, REPO, issue(40));
    await addMessage(db, conversation, said('ana-dev', 'Primera'));
    const { n } = await addMessage(db, conversation, { kind: 'ronin', sessionLogin: 'ana-dev', replyTo: 1, text: '', status: 'working' });
    const { n: later } = await addMessage(db, conversation, said('ana-dev', '¿Sigues ahí?'));
    await db
      .insertInto('pr_changes')
      .values({
        repo: REPO,
        pr: 51,
        head_sha: 'abc123',
        request: 'Primera',
        status: 'done',
        asked_by: 'ana-dev',
        conversation_id: conversation.id,
        message_n: n,
      })
      .execute();

    // Act
    const moved = await moveToEnd(db, conversation, n, later);

    // Assert
    expect(moved).toBe(later + 1);
    const { messages } = await listMessages(db, conversation.id, 'ana-dev');
    expect(messages.map((m) => [m.n, m.kind, m.replyTo])).toEqual([
      [1, 'person', null],
      [later, 'person', null],
      [moved, 'ronin', later],
    ]);
    const link = await db.selectFrom('pr_changes').select('message_n').where('conversation_id', '=', conversation.id).executeTakeFirstOrThrow();
    expect(link.message_n).toBe(moved);
  });

  it('finds nothing for an id that is not one', async () => {
    expect(await getConversation(db, 'history')).toBeNull();
  });

  it('migrates down and up again', async () => {
    // Arrange
    const migration = await import('@platform/db/migrations/0085_conversations.js');
    // The chat's actions (#1081) and its gaps (#1143) hang on it: they go first and come back after.
    const actions = await import('@platform/db/migrations/0086_chat_actions.js');
    const offered = await import('@platform/db/migrations/0087_chat_offered.js');
    const gaps = await import('@platform/db/migrations/0091_chat_gaps.js');

    // Act
    await changingSchema(() => gaps.down(db as never));
    await changingSchema(() => offered.down(db as never));
    await changingSchema(() => actions.down(db as never));
    await changingSchema(() => migration.down(db as never));
    await changingSchema(() => migration.up(db as never));
    await changingSchema(() => actions.up(db as never));
    await changingSchema(() => offered.up(db as never));
    await changingSchema(() => gaps.up(db as never));

    // Assert
    expect(await db.selectFrom('conversations').select('id').execute()).toEqual([]);
  });
});
