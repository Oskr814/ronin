import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { ChangedFile } from '@platform/integrations/contract/code-content.js';
import { lineTextIn } from '@domains/review/findings/anchor.js';
import { answersOf, markAnswer, marksOfConversation, talkedAbout } from '@domains/review/findings/answers.js';
import { listFindings, saveFindings, type NewFinding } from '@domains/review/findings/store.js';

// Invented: who may apply a coupon, checked in the controller and the service.
const PR = { repo: 'northwind/shoppingcart', pr: 41 };
const FILES = [
  {
    path: 'src/coupons/controller.ts',
    status: 'added',
    additions: 3,
    deletions: 0,
    patch: "@@ -0,0 +1,3 @@\n+@Roles('cajero', 'admin')\n+apply(code: string) {\n+  return this.coupons.apply(code);",
  },
] as ChangedFile[];
const ROLES: NewFinding = {
  path: 'src/coupons/controller.ts',
  from: 1,
  snippet: "'cajero', 'admin'",
  kind: 'covered',
  title: 'Solo cajeros y administradores',
  text: 'El controlador lo comprueba.',
};
const RACE: NewFinding = {
  path: 'src/coupons/controller.ts',
  from: 3,
  kind: 'risk',
  title: 'Dos a la vez',
  text: 'Nada impide aplicar el mismo cupón dos veces.',
};
const mark = (db: Db, n: number, marks: NewFinding[], conversationId = 'c1') =>
  markAnswer(db, { ...PR, conversationId, answerTo: n, headSha: 'aaa', marks, lineText: lineTextIn(FILES) });

describe.skipIf(!TEST_DATABASE_URL)('the answers that mark the code (#1149, part 5)', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());
  beforeEach(async () => {
    await db.deleteFrom('pr_findings').execute();
  });

  it('keeps each answer with what it marked, the last first, and points to a finding already there', async () => {
    const [found] = (await saveFindings(db, { ...PR, headSha: 'aaa', origin: 'reading', findings: [RACE], lineText: lineTextIn(FILES) })).ids;

    await mark(db, 2, [ROLES]);
    await mark(db, 5, [ROLES, RACE]);

    const all = await listFindings(db, PR.repo, PR.pr);
    const covered = all.find((f) => f.kind === 'covered')!;
    expect(all).toHaveLength(2);
    expect(covered.origin).toBe('question');
    expect((await answersOf(db, PR.repo, PR.pr)).map((a) => [a.n, a.ids.sort()])).toEqual([
      [5, [covered.id, found].sort()],
      [2, [covered.id]],
    ]);
    expect([...(await marksOfConversation(db, 'c1')).entries()].sort(([a], [b]) => a - b).map(([n, m]) => [n, m.map((x) => `${x.kind}:${x.line}`)])).toEqual([
      [2, ['covered:1']],
      [5, ['covered:1', 'risk:3']],
    ]);
  });

  it('keeps shown a mark added to the chat', async () => {
    const { ids } = await mark(db, 2, [ROLES]);

    await talkedAbout(db, PR.repo, [ids[0]!]);

    expect((await listFindings(db, PR.repo, PR.pr))[0]!.talked).toBe(true);
  });
});
