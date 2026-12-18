import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));

const { askChange, changeRefusal, changesWait, claimNextChange, finishChange, listChanges, requeueChanges } = await import('../changes-store.js');
const { changeUnderWay, failChatChanges, startChatChange } = await import('../chat-changes.js');

// The changes asked in the chat with ronin (#1079), next to the companion's:
// the same rules for who may ask, and none of them the companion's to make.

const REPO = 'northwind/shoppingcart';
const PR = 12;
const DONE = { status: 'done' as const, reply: 'Cambié el texto.', subject: 'El botón dice Pagar', commitSha: 'ccc333', files: ['cart.tsx'], costUsd: 0.03 };

describe.skipIf(!TEST_DATABASE_URL)('the changes asked in the chat', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let conversation: string;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());
  beforeEach(async () => {
    await db.deleteFrom('pr_changes').execute();
    await db.deleteFrom('conversations').execute();
    const row = await db
      .insertInto('conversations')
      .values({ kind: 'item', repo: REPO, workspace_id: null, owner: null, title: null })
      .returning('id')
      .executeTakeFirstOrThrow();
    conversation = row.id;
    await db
      .insertInto('conversation_messages')
      .values({ conversation_id: conversation, n: 1, kind: 'person', author: 'ana-dev', session_login: 'ana-dev', text: 'Que diga Pagar', status: 'taken' })
      .execute();
    await db.insertInto('conversation_sessions').values({ conversation_id: conversation, login: 'ana-dev', pid: 4242 }).execute();
  });

  const fromChat = () => startChatChange(db, { repo: REPO, pr: PR, headSha: 'aaa111', request: 'Que diga Pagar', by: 'ana-dev', conversation, n: 1 });

  it("isn't the companion's to take, nor to put back in its queue", async () => {
    // Arrange
    const id = await fromChat();

    // Act
    const claimed = await claimNextChange(db, REPO, PR);
    await requeueChanges(db, REPO, PR);
    const waits = await changesWait(db, REPO, PR);

    // Assert
    expect(claimed).toBeNull();
    expect(waits).toBe(false);
    const row = await db.selectFrom('pr_changes').select(['status', 'conversation_id', 'message_n']).where('id', '=', id).executeTakeFirstOrThrow();
    expect(row).toEqual({ status: 'working', conversation_id: conversation, message_n: 1 });
  });

  it('makes its person the owner of the changes, as one asked of the companion does', async () => {
    // Arrange
    const id = await fromChat();

    // Act
    const during = await changeUnderWay(db, REPO, PR);
    await finishChange(db, id, DONE);
    const other = await changeRefusal(db, REPO, PR, 'luis-dev');
    const mine = await changeRefusal(db, REPO, PR, 'ana-dev');
    const asked = await askChange(
      db,
      { repo: REPO, pr: PR, headSha: 'aaa111', path: null, from: null, to: null, quote: '', request: 'Y en negrita' },
      'luis-dev',
    ).catch((e: unknown) => (e as Error).message);

    // Assert
    expect(during).toEqual({ by: 'ana-dev', chat: true });
    expect(other).toMatch(/^ana-dev tiene cambios sin enviar/);
    expect(mine).toBeNull();
    expect(asked).toBe(other);
    expect((await listChanges(db, REPO, PR)).changes).toMatchObject([{ status: 'done', commitSha: 'ccc333', askedBy: 'ana-dev' }]);
  });

  it('goes with its session: alive however long it takes, cut when its process is gone', async () => {
    // Arrange
    const id = await fromChat();
    await db.updateTable('pr_changes').set({ asked_at: '2026-01-01T00:00:00Z' }).where('id', '=', id).execute();

    // Act
    const alive = (await listChanges(db, REPO, PR)).changes[0];
    const ownerAlive = await changeRefusal(db, REPO, PR, 'luis-dev');
    await db.updateTable('conversation_sessions').set({ pid: null }).execute();
    const gone = (await listChanges(db, REPO, PR)).changes[0];
    const ownerGone = await changeRefusal(db, REPO, PR, 'luis-dev');
    await failChatChanges(db, conversation, 'ana-dev', 'se cortó');

    // Assert
    expect(alive?.status).toBe('working');
    expect(ownerAlive).toMatch(/^ana-dev tiene cambios sin enviar/);
    expect(gone?.status).toBe('failed');
    expect(ownerGone).toBeNull();
    expect(await db.selectFrom('pr_changes').select(['status', 'error']).executeTakeFirstOrThrow()).toEqual({ status: 'failed', error: 'se cortó' });
  });
});
