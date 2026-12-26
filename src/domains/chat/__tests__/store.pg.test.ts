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
  withdrawMessage,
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

  describe("a person's request (#1467)", () => {
    const request = (n: number, ...related: string[]): ItemPlace => ({ item: `P-${n}`, kind: 'request', related });

    it("opens its issue's conversation, whichever is opened first", async () => {
      // Arrange
      const ofIssue = await openConversation(db, REPO, issue(911));
      const fromRequest = await openConversation(db, REPO, request(22, `${REPO}#912`));

      // Act
      const [first, second] = await Promise.all([openConversation(db, REPO, request(21, `${REPO}#911`)), openConversation(db, REPO, issue(912))]);

      // Assert
      expect(first.id).toBe(ofIssue.id);
      expect(second.id).toBe(fromRequest.id);
    });

    it('talked over before it had an issue, shares its conversation with it, unless that one has its own', async () => {
      // Arrange
      const [before, other] = [await openConversation(db, REPO, request(23)), await openConversation(db, REPO, request(24))];
      const own = await openConversation(db, REPO, issue(914));

      // Act
      await findConversation(db, request(23, `${REPO}#913`));
      const kept = await findConversation(db, request(24, `${REPO}#914`));
      const [shared, apart] = await Promise.all([findConversation(db, issue(913)), findConversation(db, issue(914))]);

      // Assert
      expect(shared?.id).toBe(before.id);
      expect([kept?.id, apart?.id]).toEqual([other.id, own.id]);
    });
  });

  describe('a message just sent, taken back to edit it', () => {
    const held = (author: string, text: string) => ({ ...said(author, text), holdMs: 60_000 });

    it('goes only while ronin has not taken it, and only for who wrote it', async () => {
      // Arrange
      const c = await openConversation(db, REPO, issue(901));
      const { n } = await addMessage(db, c, held('ana-dev', 'Con un error'));
      const { n: read } = await addMessage(db, c, said('ana-dev', 'Sin espera'));

      // Act
      const byOther = await withdrawMessage(db, c, 'luis-qa', n);
      const taken = await takeQueued(db, c.id, 'ana-dev');
      const outcomes = [await withdrawMessage(db, c, 'ana-dev', read), await withdrawMessage(db, c, 'ana-dev', n), await withdrawMessage(db, c, 'ana-dev', n)];

      // Assert
      expect(taken.map((m) => m.text)).toEqual(['Sin espera']);
      expect([byOther, ...outcomes]).toEqual([false, false, true, false]);
      expect((await listMessages(db, c.id, 'luis-qa')).messages.map((m) => m.text)).toEqual(['Sin espera']);
    });

    it('leaves the one sent after it, with its number, still to read for who had read it', async () => {
      // Arrange
      const c = await openConversation(db, REPO, issue(902));
      const { n } = await addMessage(db, c, held('ana-dev', 'Con un error'));
      await markRead(db, c, 'luis-qa', n);

      // Act
      await withdrawMessage(db, c, 'ana-dev', n);
      const again = await addMessage(db, c, held('ana-dev', 'Sin el error'));

      // Assert
      expect(again.n).toBe(n);
      expect((await getSession(db, c.id, 'luis-qa'))?.readN).toBe(n - 1);
    });

    it('takes its words out of the name of the conversation it started', async () => {
      // Arrange
      const c = await startConversation(db, { workspaceId, owner: 'eva-dev', repo: REPO, text: 'Con un error' });
      const { n } = await addMessage(db, c, held('eva-dev', 'Con un error'));

      // Act
      await withdrawMessage(db, c, 'eva-dev', n);

      // Assert
      expect((await getConversation(db, c.id))?.title).toBeNull();
    });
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
      expect(await getSession(db, c.id, 'luis-qa')).toMatchObject({ mode: null, model: null, waiting: null, status: 'idle' });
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

    it('say which are still being answered', async () => {
      // Arrange
      const own = { workspaceId, owner: 'ana-dev', repo: REPO };
      const waits = await startConversation(db, { ...own, text: 'Espera' });
      const answers = await startConversation(db, { ...own, text: 'Responde' });
      const done = await startConversation(db, { ...own, text: 'Lista' });
      await addMessage(db, waits, said('ana-dev', 'Espera'));
      await addMessage(db, answers, { kind: 'ronin', author: null, text: '', status: 'working' });
      await addMessage(db, done, { kind: 'ronin', author: null, text: 'Listo', status: 'done' });

      // Act
      const { conversations } = await listHistory(db, workspaceId, 'ana-dev');

      // Assert
      const busy = (id: string) => conversations.find((c) => c.id === id)!.busy;
      expect([busy(waits.id), busy(answers.id), busy(done.id)]).toEqual([true, true, false]);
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
