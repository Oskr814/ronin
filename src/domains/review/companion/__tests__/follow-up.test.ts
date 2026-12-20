import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { ChangeCommit, ChangedFile } from '@platform/integrations/contract/code-content.js';
import { lineTextIn } from '@domains/review/findings/anchor.js';
import { listFindings, saveFindings } from '@domains/review/findings/store.js';
import { lastAnalyzed, requestPresentation } from '@domains/review/present/store.js';
import type { PresentationRow } from '@domains/review/present/types.js';
import { analyzeNew, type FollowUpDeps } from '../follow-up.js';

const PR = { repo: 'northwind/shoppingcart', pr: 31 };
const cart = (patch: string): ChangedFile[] => [{ path: 'src/cart.ts', status: 'modified', additions: 2, deletions: 0, patch } as ChangedFile];
// At aaa: the coupon applied without checking it. At bbb, a commit checks it and logs the total.
const AT_A = cart('@@ -1,2 +1,3 @@\n const total = 0;\n+if (cupon) aplicar();\n return total;');
const AT_B = cart('@@ -1,2 +1,4 @@\n const total = 0;\n+if (cupon && valido(cupon)) aplicar();\n+console.log(total);\n return total;');
const commit = (sha: string) => ({ sha, subject: sha, author: null, authorName: 'Ana', at: null }) as ChangeCommit;

describe.skipIf(!TEST_DATABASE_URL)('Analizar lo nuevo (#1149, part 4)', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());
  beforeEach(async () => {
    await db.deleteFrom('pr_findings').execute();
    await db.deleteFrom('pr_presentations').execute();
  });

  const deps = (reply: (text: string) => string, commits = ['aaa', 'bbb']): FollowUpDeps & { said: string[] } => {
    const said: string[] = [];

    return {
      said,
      db,
      ...PR,
      prFiles: AT_B,
      cloneAt: 'bbb',
      resumed: false,
      origin: 'reading',
      commits: async () => commits.map(commit),
      compare: async () => AT_B,
      say: async (text) => {
        said.push(text);

        return { ok: true, reply: reply(text) };
      },
    };
  };
  const asked = { ...PR, headSha: 'bbb', status: 'running', source: 'reading', since: 'aaa', focus: null } as PresentationRow & { since: string };

  it('closes what the commit fixed, adds what it brought and says how many commits it read', async () => {
    const { ids } = await saveFindings(db, {
      ...PR,
      headSha: 'aaa',
      origin: 'reading',
      findings: [{ path: 'src/cart.ts', from: 2, kind: 'bug', title: 'El cupón', text: 'No se valida.' }],
      lineText: lineTextIn(AT_A),
    });
    const d = deps((text) =>
      JSON.stringify({
        fixed: [/id `([^`]+)`/.exec(text)?.[1]],
        findings: [{ path: 'src/cart.ts', from: 3, kind: 'shortcut', title: 'El log', text: 'Quedó un console.log.' }],
      }),
    );

    const made = await analyzeNew(d, asked);

    expect(d.said[0]).toContain('llegaron 1 commit');
    expect(made).toMatchObject({ commits: 1, fixed: [ids[0]], still: [] });
    expect((await listFindings(db, PR.repo, PR.pr)).map((f) => [f.title, f.status, f.fixedSha])).toEqual([
      ['El cupón', 'fixed', 'bbb'],
      ['El log', 'open', null],
    ]);
  });

  it('gives up when the head it follows is no longer in the PR, for the whole PR to be read', async () => {
    const d = deps(() => '{}', ['ccc', 'bbb']);

    const made = await analyzeNew(d, asked);

    expect(made).toBeNull();
    expect(d.said).toEqual([]);
  });

  it('knows the head of the last analysis made', async () => {
    await requestPresentation(db, { ...PR, headSha: 'aaa', by: 'ana-dev', source: 'reading' });
    await db.updateTable('pr_presentations').set({ status: 'ready', finished_at: new Date().toISOString() }).execute();
    await requestPresentation(db, { ...PR, headSha: 'bbb', by: 'ana-dev', source: 'reading', since: 'aaa' });

    const last = await lastAnalyzed(db, PR.repo, PR.pr);

    expect(last).toBe('aaa');
  });
});
