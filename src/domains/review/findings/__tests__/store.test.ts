import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { ChangedFile } from '@platform/integrations/contract/code-content.js';
import { lineTextIn } from '../anchor.js';
import { followUp, listFindings, reanchor, reopenFinding, resolveFinding, saveFindings, withdrawFindings, type NewFinding } from '../store.js';

const PR = { repo: 'northwind/shoppingcart', pr: 27 };
const file = (patch: string): ChangedFile[] => [{ path: 'src/cart.ts', status: 'modified', additions: 1, deletions: 0, patch } as ChangedFile];
// The head the findings were made at: the coupon's check on line 3.
const FIRST = file('@@ -1,3 +1,4 @@\n const total = 0;\n const items = [];\n+if (cupon) aplicar();\n return total;');
const BUG: NewFinding = { path: 'src/cart.ts', from: 3, to: 3, snippet: 'cupon', kind: 'bug', title: 'El cupón', text: 'No se valida.' };

const save = (db: Db, findings: NewFinding[], files = FIRST, headSha = 'aaa111') =>
  saveFindings(db, { ...PR, headSha, origin: 'reading', findings, lineText: lineTextIn(files) });

describe.skipIf(!TEST_DATABASE_URL)("a PR's findings", () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());
  beforeEach(async () => {
    await db.deleteFrom('pr_findings').execute();
  });

  it('anchors each one to its line, and leaves out one without lines', async () => {
    const saved = await save(db, [BUG, { ...BUG, from: undefined, to: undefined, title: 'El archivo' }]);

    const found = await listFindings(db, PR.repo, PR.pr);

    expect(saved).toEqual({ added: 1, updated: 0, kept: 0, skipped: 1, ids: [found[0]!.id, null] });
    expect(found).toMatchObject([
      {
        path: 'src/cart.ts',
        side: 'new',
        lineFrom: 3,
        lineTo: 3,
        snippet: 'cupon',
        lineText: 'if (cupon) aplicar();',
        status: 'open',
        origin: 'reading',
        foundSha: 'aaa111',
        seenSha: 'aaa111',
      },
    ]);
  });

  it('withdraws the ones asked for, but not one resolved, talked about or that an answer points to (#1470)', async () => {
    // Arrange
    const kinds = ['bug', 'risk', 'decision', 'shortcut', 'behavior'] as const;
    const { ids } = await save(
      db,
      kinds.map((kind) => ({ ...BUG, kind, title: kind })),
    );
    const [gone, resolved, talked, answered] = ids as string[];
    await resolveFinding(db, { ...PR, id: resolved!, by: 'ana-dev' });
    await db.updateTable('pr_findings').set({ talked: true }).where('id', '=', talked!).execute();
    await db.insertInto('pr_finding_answers').values({ finding_id: answered!, conversation_id: 'c1', answer_to: 1 }).execute();

    // Act
    const count = await withdrawFindings(db, { ...PR, ids: [gone!, resolved!, talked!, answered!] });

    // Assert
    expect(count).toBe(1);
    expect((await listFindings(db, PR.repo, PR.pr)).map((f) => f.title).sort()).toEqual(['behavior', 'decision', 'risk', 'shortcut']);
  });

  it('updates the one already found on the same line instead of adding it again', async () => {
    await save(db, [BUG]);

    const saved = await save(db, [{ ...BUG, text: 'Nadie lo valida antes de aplicarlo.' }], FIRST, 'bbb222');

    expect(saved).toMatchObject({ added: 0, updated: 1 });
    expect(await listFindings(db, PR.repo, PR.pr)).toMatchObject([
      { text: 'Nadie lo valida antes de aplicarlo.', foundSha: 'aaa111', seenSha: 'bbb222', status: 'open' },
    ]);
  });

  it('keeps what the review says of one, and a mark of the chat on it leaves that as it was', async () => {
    // Arrange
    const detail = { severity: 'critical', confidence: 'high', fix: 'Validarlo.', fixCode: 'validar(cupon);' } as const;
    await save(db, [{ ...BUG, ...detail }]);

    // Act
    await save(db, [{ ...BUG, text: 'Lo dice el chat.' }]);
    const marked = await listFindings(db, PR.repo, PR.pr);
    await save(db, [{ ...BUG, severity: 'minor' }]);
    const again = await listFindings(db, PR.repo, PR.pr);

    // Assert
    expect(marked).toMatchObject([{ text: 'Lo dice el chat.', ...detail }]);
    expect(again).toMatchObject([{ severity: 'minor', confidence: null, fix: null, fixCode: null }]);
  });

  it('doesn’t bring back a resolved one while its line is the same, and adds it if its line changed', async () => {
    await save(db, [BUG]);
    const [first] = await listFindings(db, PR.repo, PR.pr);
    await resolveFinding(db, { ...PR, id: first!.id, by: 'persona' });
    const changed = file('@@ -1,3 +1,4 @@\n const total = 0;\n const items = [];\n+if (cupon !== null) aplicar();\n return total;');

    const same = await save(db, [BUG]);
    const other = await save(db, [BUG], changed, 'bbb222');

    expect(same).toMatchObject({ added: 0, kept: 1, ids: [null] });
    expect(other).toMatchObject({ added: 1, kept: 0 });
    expect((await listFindings(db, PR.repo, PR.pr)).map((f) => [f.status, f.lineText])).toEqual([
      ['resolved', 'if (cupon) aplicar();'],
      ['open', 'if (cupon !== null) aplicar();'],
    ]);
  });

  it('resolves and opens again by a person, but never what marks the covered code', async () => {
    await save(db, [BUG]);
    const [found] = await listFindings(db, PR.repo, PR.pr);
    const covered = await db
      .insertInto('pr_findings')
      .values({
        ...PR,
        path: 'src/cart.ts',
        line_from: 1,
        line_to: 1,
        line_text: 'const total = 0;',
        kind: 'covered',
        title: 'x',
        text: 'y',
        origin: 'question',
        found_sha: 'aaa111',
        seen_sha: 'aaa111',
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    const resolved = await resolveFinding(db, { ...PR, id: found!.id, by: 'persona' });
    const reopened = await reopenFinding(db, { ...PR, id: found!.id });
    const notCovered = await resolveFinding(db, { ...PR, id: covered.id, by: 'persona' });
    const otherPr = await resolveFinding(db, { ...PR, pr: 28, id: found!.id, by: 'persona' });

    expect(resolved).toMatchObject({ status: 'resolved', resolvedBy: 'persona' });
    expect(reopened).toMatchObject({ status: 'open', resolvedBy: null, resolvedAt: null });
    expect([notCovered, otherPr]).toEqual([null, null]);
  });

  it('moves one to where its line went on a new head, and leaves it stale if its line changed', async () => {
    await save(db, [BUG, { ...BUG, from: 1, to: 1, snippet: undefined, kind: 'decision', title: 'El total' }]);
    const moved = file('@@ -1,3 +1,6 @@\n const total = 0;\n const items = [];\n+// nuevo\n+// otro\n+if (cupon) aplicar();\n return total;');
    const gone = file('@@ -1,3 +1,4 @@\n-const total = 0;\n+let total = 0;\n const items = [];\n+if (cupon) aplicar();\n return total;');

    const first = await reanchor(db, { ...PR, headSha: 'bbb222', files: moved });
    const again = await reanchor(db, { ...PR, headSha: 'bbb222', files: moved });
    await reanchor(db, { ...PR, headSha: 'ccc333', files: gone });
    // The stale one stays stale since ccc333; the open one is placed again.
    const later = await reanchor(db, { ...PR, headSha: 'ddd444', files: gone });

    expect([first, again, later]).toEqual([2, 0, 1]);
    expect((await listFindings(db, PR.repo, PR.pr)).map((f) => [f.title, f.status, f.lineFrom, f.foundSha, f.seenSha])).toEqual([
      ['El total', 'stale', 1, 'aaa111', 'ccc333'],
      ['El cupón', 'open', 3, 'aaa111', 'ddd444'],
    ]);
  });

  it('follows a renamed file to its new path', async () => {
    await save(db, [BUG]);
    const renamed = [{ ...FIRST[0]!, path: 'src/checkout/cart.ts', previousPath: 'src/cart.ts', status: 'renamed' } as ChangedFile];

    await reanchor(db, { ...PR, headSha: 'bbb222', files: renamed });

    expect(await listFindings(db, PR.repo, PR.pr)).toMatchObject([{ path: 'src/checkout/cart.ts', lineFrom: 3, status: 'open' }]);
  });

  it('closes the ones a commit fixed and says again or places again the ones that hold, never a resolved one', async () => {
    const TOTAL: NewFinding = { ...BUG, from: 1, to: 1, snippet: undefined, kind: 'risk', title: 'El total' };
    const ITEMS: NewFinding = { ...BUG, from: 2, to: 2, snippet: undefined, kind: 'decision', title: 'Los ítems' };
    const { ids } = await save(db, [BUG, TOTAL, ITEMS]);
    const [bug, total, items] = ids as string[];
    await resolveFinding(db, { ...PR, id: items!, by: 'ana-dev' });

    const done = await followUp(db, {
      ...PR,
      headSha: 'bbb222',
      said: { fixed: [bug!, items!], still: [{ id: total!, from: 2, text: 'Empieza en cero.' }, { id: bug! }] },
      lineText: lineTextIn(FIRST),
    });

    expect(done).toEqual({ fixed: [bug], still: [total] });
    const now = new Map((await listFindings(db, PR.repo, PR.pr)).map((f) => [f.title, f]));
    expect(now.get('El cupón')).toMatchObject({ status: 'fixed', fixedSha: 'bbb222' });
    expect(now.get('El total')).toMatchObject({ status: 'open', lineFrom: 2, lineText: 'const items = [];', text: 'Empieza en cero.', seenSha: 'bbb222' });
    expect(now.get('Los ítems')).toMatchObject({ status: 'resolved', fixedSha: null });
  });
});
