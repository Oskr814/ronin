import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import { newConversation, REPO, says } from './helpers.js';

// When a person's session gets a process, how its answer is stopped, and how
// many are up at once. The processes: this test's own pid is one that lives,
// GONE one that doesn't.

const ANA = 'ana-dev';
const LUIS = 'luis-qa';
const ALIVE = process.pid;
const GONE = 2_147_483_000;

const launched: Array<Record<string, unknown>> = [];
const published: Array<Record<string, unknown>> = [];
let quotaOut = false;

vi.mock('@platform/workers/worker-launch.js', () => ({ launchWorker: (_name: string, request: Record<string, unknown>) => launched.push(request) }));
vi.mock('@platform/quotas/gate.js', () => ({ repoQuotaOut: async () => quotaOut }));
vi.mock('@platform/events/bus.js', () => ({ publishQuietly: (_db: unknown, event: Record<string, unknown>) => published.push(event) }));

const { withActiveRepo } = await import('@platform/agents/repo-context.js');
const { stopAnswer, sweepChats, wake } = await import('../lifecycle.js');
const { takePlace, waitPlace } = await import('../capacity.js');
const { waitInLine } = await import('../lines.js');
const { addMessage, claimPid, claimStart, ensureSession, getSession, listMessages, takeQueued, updateSession } = await import('../store.js');

const controls = () => published.filter((e) => e.type === 'chat-control');

describe.skipIf(!TEST_DATABASE_URL)("the life of a person's session", () => {
  let db: Db;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });

  afterAll(async () => {
    await drop();
  });

  beforeEach(async () => {
    launched.length = 0;
    published.length = 0;
    quotaOut = false;
    await db.deleteFrom('conversations').execute();
  });

  const sweep = () => withActiveRepo({ productRepo: REPO, productRepoPath: '/tmp/x' } as never, () => sweepChats(db, async () => 'arregla-el-carrito'));
  const shown = async (id: string) => (await listMessages(db, id, ANA)).messages.map((m) => [m.kind, m.status, m.text]);

  it('gets one process however many messages come, which only one takes as its own', async () => {
    // Arrange
    const conversation = await newConversation(db);

    // Act
    const woken = await Promise.all([1, 2, 3].map(() => wake(db, conversation, ANA, 'arregla-el-carrito')));
    const owned = [await claimPid(db, conversation, ANA, ALIVE), await claimPid(db, conversation, ANA, GONE)];
    const again = await wake(db, conversation, ANA, 'otra-rama');

    // Assert
    expect(woken.filter(Boolean)).toHaveLength(1);
    expect(launched).toEqual([{ repo: REPO, conversation: conversation.id, login: ANA, branch: 'arregla-el-carrito' }]);
    expect(owned).toEqual([true, false]);
    expect(again).toBe(false);
    // The one that's up hears which branch the item has now.
    expect(controls().at(-1)).toEqual({ type: 'chat-control', conversation: conversation.id, login: ANA, branch: 'otra-rama' });
  });

  it('is gone when another process has its pid, as after the machine restarts: its answer is closed and it can be written to again (#1159)', async () => {
    // Arrange
    const conversation = await newConversation(db);
    const stopped = await newConversation(db);
    for (const c of [conversation, stopped]) {
      await ensureSession(db, c.id, ANA);
      await updateSession(db, c, ANA, { status: 'open', pid: ALIVE });
      await addMessage(db, c, { kind: 'ronin', sessionLogin: ANA, text: '', status: 'working' });
    }
    await db.updateTable('conversation_sessions').set({ pid_mark: 'otro-arranque:1' }).execute();

    // Act
    await stopAnswer(db, stopped, ANA);
    await sweep();

    // Assert
    expect(await getSession(db, conversation.id, ANA)).toMatchObject({ status: 'idle', pid: null, pidMark: null });
    expect((await shown(conversation.id))[0]).toEqual(['ronin', 'failed', 'La respuesta se cortó porque ronin se reinició.']);
    expect((await shown(stopped.id))[0]![1]).toBe('failed');
    expect(await wake(db, conversation, ANA, null)).toBe(true);
  });

  it('gets another when the one it had is gone, also one that never came to start', async () => {
    // Arrange
    const died = await newConversation(db);
    await ensureSession(db, died.id, ANA);
    await updateSession(db, died, ANA, { status: 'open', pid: GONE });
    const never = await newConversation(db);
    await ensureSession(db, never.id, ANA);
    await claimStart(db, never, ANA, { status: 'idle' });

    // Act
    const replaced = await wake(db, died, ANA, null);
    const soon = await wake(db, never, ANA, null);
    await db
      .updateTable('conversation_sessions')
      .set({ active_at: new Date(Date.now() - 6 * 60_000).toISOString() })
      .where('conversation_id', '=', never.id)
      .execute();
    const later = await wake(db, never, ANA, null);

    // Assert
    expect([replaced, soon, later]).toEqual([true, false, true]);
  });

  it('asks its process to stop the answer under way, and only the one of who asks', async () => {
    // Arrange
    const conversation = await newConversation(db);
    for (const login of [ANA, LUIS]) {
      await ensureSession(db, conversation.id, login);
      await updateSession(db, conversation, login, { status: 'open', pid: ALIVE });
      await addMessage(db, conversation, { kind: 'ronin', sessionLogin: login, text: 'Iba', status: 'working' });
    }

    // Act
    await stopAnswer(db, conversation, ANA);

    // Assert
    expect(controls()).toEqual([{ type: 'chat-control', conversation: conversation.id, login: ANA, stop: true }]);
    expect((await shown(conversation.id)).map(([, status]) => status)).toEqual(['working', 'working']);
  });

  it('takes out of the queue what nobody answers yet, and says it', async () => {
    // Arrange
    const conversation = await newConversation(db);
    await says(db, conversation, ANA, 'Hola');
    await says(db, conversation, LUIS, 'Yo también');
    await ensureSession(db, conversation.id, ANA);
    await updateSession(db, conversation, ANA, { waiting: { text: 'Sin cuota' } });

    // Act
    await stopAnswer(db, conversation, ANA);
    await stopAnswer(db, conversation, ANA);

    // Assert
    expect(await shown(conversation.id)).toEqual([
      ['person', 'done', 'Hola'],
      ['person', 'queued', 'Yo también'],
      ['system', 'notice', `${ANA} detuvo la respuesta.`],
    ]);
    expect((await getSession(db, conversation.id, ANA))!.waiting).toBeNull();
  });

  it('leaves nothing for the tick to answer when its process had died', async () => {
    // Arrange
    const conversation = await newConversation(db);
    await says(db, conversation, ANA, 'Hola');
    await takeQueued(db, conversation.id, ANA);
    await addMessage(db, conversation, { kind: 'ronin', sessionLogin: ANA, text: 'Iba por', status: 'working' });
    await ensureSession(db, conversation.id, ANA);
    await updateSession(db, conversation, ANA, { status: 'open', pid: GONE });

    // Act
    await stopAnswer(db, conversation, ANA);
    await sweep();

    // Assert
    expect(await shown(conversation.id)).toEqual([
      ['person', 'done', 'Hola'],
      ['ronin', 'failed', 'Iba por'],
      ['system', 'notice', `${ANA} detuvo la respuesta.`],
    ]);
    expect(launched).toEqual([]);
    expect((await getSession(db, conversation.id, ANA))!.status).toBe('idle');
  });

  it('is taken up again by the tick when something waits and the quota is back, and not while its process lives', async () => {
    // Arrange
    const waiting = await newConversation(db);
    await says(db, waiting, ANA, 'Hola');
    await ensureSession(db, waiting.id, ANA);
    const busy = await newConversation(db);
    await says(db, busy, LUIS, 'Hola');
    await ensureSession(db, busy.id, LUIS);
    await updateSession(db, busy, LUIS, { status: 'open', pid: ALIVE });

    // Act
    quotaOut = true;
    await sweep();
    const without = launched.length;
    quotaOut = false;
    await sweep();

    // Assert
    expect(without).toBe(0);
    expect(launched).toEqual([{ repo: REPO, conversation: waiting.id, login: ANA, branch: 'arregla-el-carrito' }]);
  });

  it('opens only while there is a place, and asks the quietest one with nothing to answer to make it', async () => {
    // Arrange
    const [answering, quiet, next] = [await newConversation(db), await newConversation(db), await newConversation(db)];
    for (const c of [answering, quiet, next]) await ensureSession(db, c.id, ANA);
    await says(db, answering, ANA, 'Hola');
    const first = await takePlace(db, answering, ANA, { pid: ALIVE, max: 2 });
    const second = await takePlace(db, quiet, ANA, { pid: ALIVE, max: 2 });

    // Act
    const third = await takePlace(db, next, ANA, { pid: ALIVE, max: 2 });
    await updateSession(db, quiet, ANA, { pid: GONE });
    const after = await takePlace(db, next, ANA, { pid: ALIVE, max: 2 });

    // Assert
    expect([first.taken, second.taken]).toEqual([true, true]);
    expect(third).toEqual({ taken: false, quiet: { conversationId: quiet.id, login: ANA } });
    expect(after.taken).toBe(true);
    expect(await getSession(db, next.id, ANA)).toMatchObject({ status: 'open', pid: ALIVE });
  });

  it('says it waits for a place, and stops waiting when the person does', async () => {
    // Arrange
    const [open, next] = [await newConversation(db), await newConversation(db)];
    for (const c of [open, next]) await ensureSession(db, c.id, ANA);
    await takePlace(db, open, ANA, { pid: ALIVE, max: 1 });
    await says(db, next, ANA, 'Hola');

    // Act
    const waiting = waitPlace(db, next, ANA, { pid: ALIVE, max: 1, againMs: 10, sayAfterMs: 20 });
    await vi.waitFor(async () => expect((await getSession(db, next.id, ANA))!.waiting).not.toBeNull());
    await stopAnswer(db, next, ANA);
    const placed = await waiting;

    // Assert
    expect(placed).toBe(false);
    expect(controls()).toContainEqual({ type: 'chat-control', conversation: open.id, login: ANA, pause: true });
    expect((await shown(next.id)).filter(([kind]) => kind === 'system').map(([, , text]) => text)).toEqual([
      'Ya está abierto el máximo de conversaciones con ronin: el mensaje espera su turno.',
      `${ANA} detuvo la respuesta.`,
    ]);
  });

  it('never says it waits once it was stopped, whichever comes first', async () => {
    // Arrange: stopped just after it was seen in the queue; and at the same time, many times.
    const late = await newConversation(db);
    await ensureSession(db, late.id, ANA);
    await says(db, late, ANA, 'Hola');
    const both = await Promise.all(Array.from({ length: 8 }, () => newConversation(db)));
    for (const c of both) {
      await ensureSession(db, c.id, ANA);
      await says(db, c, ANA, 'Hola');
    }
    const lines = async (id: string) => (await shown(id)).filter(([kind]) => kind === 'system').map(([, , text]) => text);

    // Act
    await stopAnswer(db, late, ANA);
    await waitInLine(db, late, ANA, 'Espera su turno.');
    for (const c of both) await Promise.all([waitInLine(db, c, ANA, 'Espera su turno.'), stopAnswer(db, c, ANA)]);

    // More at once than the pool has connections: none may wait for another's.
    const clicked = both[0]!;
    await says(db, clicked, ANA, '¿Sigues?');
    await Promise.all(Array.from({ length: 10 }, () => stopAnswer(db, clicked, ANA)));

    // Assert
    expect((await lines(clicked.id)).filter((l) => l.includes('detuvo'))).toHaveLength(2);
    expect(await lines(late.id)).toEqual([`${ANA} detuvo la respuesta.`]);
    for (const c of [late, ...both]) {
      expect((await lines(c.id)).at(-1)).toBe(`${ANA} detuvo la respuesta.`);
      expect((await getSession(db, c.id, ANA))!.waiting).toBeNull();
    }
  });
});
