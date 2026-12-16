import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';

vi.mock('@platform/workers/worker-launch.js', () => ({ launchWorker: vi.fn(() => 123) }));
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));

const { launchWorker } = await import('@platform/workers/worker-launch.js');
const {
  askPrQuestion,
  claimNext,
  companionAges,
  deleteThread,
  failWaiting,
  finishPrQuestion,
  listPrQuestions,
  prThread,
  requeue,
  resolveThread,
  stampCompanion,
  threadOpener,
} = await import('../store.js');
const { askChange, ChangeRefused } = await import('../changes-store.js');
const { ensureCompanion, keepCompanion } = await import('../launch.js');
const { claimPresentation, getPresentation, requestPresentation } = await import('@domains/review/present/store.js');

const AT = { repo: 'northwind/shoppingcart', pr: 12, headSha: 'aaa111', path: 'src/a.ts', from: 3, to: 5, quote: 'const x = 40;', question: '¿Por qué 40?' };

describe.skipIf(!TEST_DATABASE_URL)("a PR's companion: its questions and its process", () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());
  beforeEach(async () => {
    await db.deleteFrom('pr_changes').execute();
    await db.deleteFrom('pr_questions').execute();
    await db.deleteFrom('pr_companions').execute();
    await db.deleteFrom('pr_presentations').execute();
    vi.mocked(launchWorker).mockClear();
  });

  it('answers the questions one at a time, the oldest first', async () => {
    const first = await askPrQuestion(db, AT, 'ana-dev');
    const second = await askPrQuestion(db, { ...AT, question: '¿Y esto?' }, 'luis-dev');

    const claimed = await claimNext(db, AT.repo, AT.pr);
    await finishPrQuestion(db, first.id, { answer: 'Lo pidió bodega.', costUsd: 0.01 });
    const next = await claimNext(db, AT.repo, AT.pr);
    const none = await claimNext(db, AT.repo, AT.pr);
    const listed = await listPrQuestions(db, AT.repo, AT.pr);

    expect([claimed?.id, next?.id, none]).toEqual([first.id, second.id, null]);
    expect(listed).toEqual([
      expect.objectContaining({ path: 'src/a.ts', from: 3, to: 5, quote: 'const x = 40;', answer: 'Lo pidió bodega.', status: 'answered', askedBy: 'ana-dev' }),
      expect.objectContaining({ question: '¿Y esto?', status: 'answering' }),
    ]);
  });

  it('goes on in a thread, from its first question, and keeps the change ronin offered in it', async () => {
    // Arrange
    const first = await askPrQuestion(db, AT, 'ana-dev');
    await finishPrQuestion(db, first.id, { answer: 'Es el tope.', costUsd: 0.01 });
    const reply = await askPrQuestion(db, { ...AT, question: 'Hazlo 50', parentId: first.id }, 'ana-dev');

    // Act
    await finishPrQuestion(db, reply.id, { answer: 'Cambiaría el 40 por 50.', costUsd: 0.01, proposedChange: 'Poner 50 en vez de 40' });
    const thread = await prThread(db, AT.repo, AT.pr, first.id);
    const opener = await threadOpener(db, AT.repo, AT.pr, reply.id);
    await askChange(db, { ...AT, request: 'Poner 50 en vez de 40', questionId: reply.id }, 'ana-dev');
    const twice = await askChange(db, { ...AT, request: 'Poner 50 en vez de 40', questionId: reply.id }, 'ana-dev').catch((e: unknown) => e);

    // Assert
    expect(thread.map((q) => [q.question, q.parentId, q.proposedChange])).toEqual([
      ['¿Por qué 40?', null, null],
      ['Hazlo 50', first.id, 'Poner 50 en vez de 40'],
    ]);
    expect(opener?.id).toBe(first.id);
    expect(twice).toBeInstanceOf(ChangeRefused);
  });

  it('resolves a thread on its first question, and a reply in it opens it again', async () => {
    // Arrange
    const first = await askPrQuestion(db, AT, 'ana-dev');
    const reply = await askPrQuestion(db, { ...AT, question: 'Hazlo 50', parentId: first.id }, 'ana-dev');

    // Act
    const onReply = await resolveThread(db, AT.repo, AT.pr, reply.id, 'luis-dev');
    const done = await resolveThread(db, AT.repo, AT.pr, first.id, 'luis-dev');
    const resolved = (await listPrQuestions(db, AT.repo, AT.pr)).find((q) => q.id === first.id)?.resolvedBy;
    await askPrQuestion(db, { ...AT, question: 'Y en la otra lista', parentId: first.id }, 'ana-dev');
    const reopened = (await listPrQuestions(db, AT.repo, AT.pr)).find((q) => q.id === first.id)?.resolvedBy;

    // Assert
    expect(onReply).toBe(false);
    expect(done).toBe(true);
    expect(resolved).toBe('luis-dev');
    expect(reopened).toBeNull();
  });

  it('deletes a thread with its replies, by anyone, and leaves the change made from it', async () => {
    // Arrange
    const first = await askPrQuestion(db, AT, 'ana-dev');
    const reply = await askPrQuestion(db, { ...AT, question: 'Hazlo 50', parentId: first.id }, 'ana-dev');
    await askChange(db, { ...AT, request: 'Poner 50', questionId: reply.id }, 'ana-dev');

    // Act
    const onReply = await deleteThread(db, AT.repo, AT.pr, reply.id);
    const done = await deleteThread(db, AT.repo, AT.pr, first.id);

    // Assert
    expect([onReply, done]).toEqual([false, true]);
    expect(await listPrQuestions(db, AT.repo, AT.pr)).toEqual([]);
    expect(await db.selectFrom('pr_changes').select(['request', 'question_id']).execute()).toEqual([{ request: 'Poner 50', question_id: null }]);
  });

  it('fails what still waits when the process cannot go on, and what was left unanswered too long', async () => {
    const waiting = await askPrQuestion(db, AT, 'ana-dev');
    const old = await askPrQuestion(db, { ...AT, pr: 13 }, 'ana-dev');
    await sql`update pr_questions set asked_at = now() - interval '1 hour' where id = ${old.id}`.execute(db);

    await failWaiting(db, AT.repo, AT.pr, 'el pull request está cerrado');
    const [mine] = await listPrQuestions(db, AT.repo, AT.pr);
    const [stale] = await listPrQuestions(db, AT.repo, 13);

    expect(mine).toMatchObject({ id: waiting.id, status: 'failed', error: 'el pull request está cerrado' });
    expect(stale).toMatchObject({ status: 'failed', error: expect.stringContaining('se cortó') });
  });

  it('launches the process only when none is up or starting', async () => {
    const launched = await ensureCompanion(db, { repo: AT.repo, pr: AT.pr });
    const starting = await ensureCompanion(db, { repo: AT.repo, pr: AT.pr });
    await stampCompanion(db, AT.repo, AT.pr, 'beat_at');
    const up = await ensureCompanion(db, { repo: AT.repo, pr: AT.pr });
    await stampCompanion(db, AT.repo, AT.pr, 'beat_at', null);
    await sql`update pr_companions set launched_at = now() - interval '5 minutes'`.execute(db);
    const again = await ensureCompanion(db, { repo: AT.repo, pr: AT.pr });

    expect([launched, starting, up, again]).toEqual(['launched', 'starting', 'up', 'launched']);
    expect(launchWorker).toHaveBeenCalledTimes(2);
    expect(launchWorker).toHaveBeenCalledWith('domains/review/companion/worker', { repo: AT.repo, pr: AT.pr });
  });

  it('gives back to the next process what the one that went left half done', async () => {
    // Arrange
    const asked = await askPrQuestion(db, AT, 'ana-dev');
    await requestPresentation(db, { ...AT, by: 'ana-dev', source: 'run' });
    await claimNext(db, AT.repo, AT.pr);
    await claimPresentation(db, AT.repo, AT.pr);

    // Act
    await requeue(db, AT.repo, AT.pr);

    // Assert
    expect((await claimNext(db, AT.repo, AT.pr))?.id).toBe(asked.id);
    expect(await getPresentation(db, AT)).toMatchObject({ status: 'pending' });
  });

  it('launches the process again while something waits, though it still looks up (#898)', async () => {
    // Arrange
    await stampCompanion(db, AT.repo, AT.pr, 'launched_at');
    await sql`update pr_companions set launched_at = now() - interval '5 minutes', beat_at = now() - interval '1 minute'`.execute(db);
    await keepCompanion(db, { repo: AT.repo, pr: AT.pr });
    const idle = vi.mocked(launchWorker).mock.calls.length;

    // Act
    await requestPresentation(db, { ...AT, by: 'ana-dev', source: 'run' });
    await keepCompanion(db, { repo: AT.repo, pr: AT.pr });

    // Assert
    expect(idle).toBe(0);
    expect(launchWorker).toHaveBeenCalledTimes(1);
  });

  it('knows how long ago someone had the PR open', async () => {
    const before = await companionAges(db, AT.repo, AT.pr);

    await stampCompanion(db, AT.repo, AT.pr, 'watched_at');
    const after = await companionAges(db, AT.repo, AT.pr);

    expect(before.watched_at).toBeNull();
    expect(after.watched_at).toBeLessThan(5_000);
  });
});
