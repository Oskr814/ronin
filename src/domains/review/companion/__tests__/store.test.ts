import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';

vi.mock('@platform/workers/worker-launch.js', () => ({ launchWorker: vi.fn(() => 123) }));
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));

const { launchWorker } = await import('@platform/workers/worker-launch.js');
const { companionAges, listPrQuestions, requeue, stampCompanion } = await import('../store.js');
const { ensureCompanion, keepCompanion } = await import('../launch.js');
const { claimPresentation, getPresentation, requestPresentation } = await import('@domains/review/present/store.js');

const AT = { repo: 'northwind/shoppingcart', pr: 12, headSha: 'aaa111', path: 'src/a.ts', from: 3, to: 5, quote: 'const x = 40;', question: '¿Por qué 40?' };

describe.skipIf(!TEST_DATABASE_URL)("a PR's companion: what was asked of it, and its process", () => {
  let db: Db;
  let drop: () => Promise<void>;
  // A question as Archivos saved it before the chat (#959): nothing writes one now.
  const saved = async (row: Record<string, unknown> = {}) => {
    const values = {
      repo: AT.repo,
      pr: AT.pr,
      head_sha: AT.headSha,
      path: AT.path,
      line_from: AT.from,
      line_to: AT.to,
      quote: AT.quote,
      question: AT.question,
      status: 'answered',
      asked_by: 'ana-dev',
      ...row,
    };
    const { id } = await db
      .insertInto('pr_questions')
      .values(values as never)
      .returning('id')
      .executeTakeFirstOrThrow();

    return String(id);
  };
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());
  beforeEach(async () => {
    await db.deleteFrom('pr_changes').execute();
    await db.deleteFrom('pr_questions').execute();
    await db.deleteFrom('pr_companions').execute();
    await db.deleteFrom('pr_presentations').execute();
    vi.mocked(launchWorker).mockClear();
  });

  it('still lists what was asked before the chat took the questions (#959), as it was', async () => {
    // Arrange
    const first = await saved({ answer: 'Es el tope.', status: 'answered', resolved_by: 'luis-dev' });
    await saved({ question: 'Hazlo 50', answer: 'Cambiaría el 40 por 50.', status: 'answered', parent_id: first, proposed_change: 'Poner 50 en vez de 40' });

    // Act
    const listed = await listPrQuestions(db, AT.repo, AT.pr);

    // Assert
    expect(listed.map((q) => [q.question, q.answer, q.parentId, q.proposedChange, q.resolvedBy])).toEqual([
      ['¿Por qué 40?', 'Es el tope.', null, null, 'luis-dev'],
      ['Hazlo 50', 'Cambiaría el 40 por 50.', first, 'Poner 50 en vez de 40', null],
    ]);
    expect(listed[0]).toMatchObject({ path: 'src/a.ts', from: 3, to: 5, quote: 'const x = 40;', askedBy: 'ana-dev' });
  });

  it('shows one left without an answer as cut, and never launches the process for it', async () => {
    // Arrange
    await saved({ status: 'pending', asked_at: sql`now() - interval '1 hour'` });
    await saved({ question: '¿Y esto?', status: 'pending' });

    // Act
    const listed = await listPrQuestions(db, AT.repo, AT.pr);
    await keepCompanion(db, { repo: AT.repo, pr: AT.pr });

    // Assert
    expect(listed.map((q) => q.status)).toEqual(['failed', 'pending']);
    expect(listed[0]!.error).toContain('se cortó');
    expect(launchWorker).not.toHaveBeenCalled();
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

  it('gives back to the next process the presentation the one that went left half done', async () => {
    // Arrange
    await requestPresentation(db, { ...AT, by: 'ana-dev', source: 'run' });
    await claimPresentation(db, AT.repo, AT.pr);

    // Act
    await requeue(db, AT.repo, AT.pr);

    // Assert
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
