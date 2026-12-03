import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { askQuestion, finishQuestion, getQuestion, listQuestions, listReviewed, noteQuestionRun, setReviewed } from '../questions.js';

const PART = { repo: 'acme/web', pr: 12, headSha: 'aaa111', path: 'src/a.ts', part: 1 };

describe.skipIf(!TEST_DATABASE_URL)('questions and marks on a presentation', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());
  beforeEach(async () => {
    await db.deleteFrom('presentation_questions').execute();
    await db.deleteFrom('presentation_reviewed').execute();
  });

  it('keeps each question with its part, and ronin’s answer once it comes', async () => {
    const asked = await askQuestion(db, PART, '¿Por qué 40?', 'ana-dev');
    await askQuestion(db, { ...PART, headSha: 'bbb222' }, '¿Y en el head nuevo?', 'ana-dev');
    await noteQuestionRun(db, asked.id, 'run-1');
    await finishQuestion(db, asked.id, { answer: 'Lo pidió bodega.' });

    const listed = await listQuestions(db, 'acme/web', 12, 'aaa111');
    const one = await getQuestion(db, asked.id);

    expect(listed).toEqual([
      expect.objectContaining({
        path: 'src/a.ts',
        part: 1,
        question: '¿Por qué 40?',
        answer: 'Lo pidió bodega.',
        status: 'answered',
        runId: 'run-1',
        askedBy: 'ana-dev',
      }),
    ]);
    expect(one).toMatchObject({ repo: 'acme/web', pr: 12, headSha: 'aaa111', status: 'answered' });
  });

  it('counts a question nobody answered in hours as failed', async () => {
    await askQuestion(db, PART, '¿Qué pasa con cero?', 'ana-dev');
    await db
      .updateTable('presentation_questions')
      .set({ asked_at: sql<string>`now() - interval '3 hours'` })
      .execute();

    const [question] = await listQuestions(db, 'acme/web', 12, 'aaa111');

    expect(question).toMatchObject({ status: 'failed', error: 'la corrida se cortó sin responder' });
  });

  it('keeps each person’s “Me convence” to themselves, and takes it back', async () => {
    await setReviewed(db, PART, 'ana-dev', true);
    await setReviewed(db, PART, 'ana-dev', true);
    await setReviewed(db, { ...PART, part: 2 }, 'ana-dev', true);
    await setReviewed(db, PART, 'beto-dev', true);
    await setReviewed(db, { ...PART, part: 2 }, 'ana-dev', false);

    const ana = await listReviewed(db, 'acme/web', 12, 'aaa111', 'ana-dev');

    expect(ana).toEqual(['src/a.ts#1']);
  });
});
