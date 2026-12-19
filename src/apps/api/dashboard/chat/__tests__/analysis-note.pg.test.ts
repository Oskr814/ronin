import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import type { ChangedFile } from '@platform/integrations/contract/code-content.js';
import { listMessages, openConversation } from '@domains/chat/store.js';
import { lineTextIn } from '@domains/review/findings/anchor.js';
import { saveFindings, type NewFinding } from '@domains/review/findings/store.js';
import { claimPresentation, failPresentations, finishPresentation, requestPresentation } from '@domains/review/present/store.js';
import type { Presentation } from '@domains/review/present/types.js';

// What ronin says when an analysis asked in the chat ends (#1149, part 3),
// on a real database: one line in the conversation that asked, once, with
// the possible errors first; nothing for ronin's own PR, which nobody asked
// for in the chat. Invented data: a coupon that leaves a total below zero.

const REPO = 'northwind/shoppingcart';
const HEAD = 'a'.repeat(40);
let db: Db | null = null;
let pr = 60;

vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('@platform/db/db.js')>()), getDb: () => db }));

const { findingsLeftText, noteAnalysis } = await import('../analysis-note.js');

const FILES = [
  {
    path: 'src/cart/coupon.ts',
    status: 'modified',
    additions: 2,
    deletions: 0,
    patch: '@@ -1,2 +1,4 @@\n export function apply(total, discount) {\n+  if (!discount) return total;\n+  return total - discount;\n }',
  } as ChangedFile,
];
const BUG: NewFinding = { path: 'src/cart/coupon.ts', from: 3, snippet: 'total - discount', kind: 'bug', title: 'Puede quedar negativo', text: 'Sin tope.' };
const RISK: NewFinding = { path: 'src/cart/coupon.ts', from: 2, snippet: '!discount', kind: 'risk', title: 'Cero no aplica', text: 'Un cero vuelve igual.' };

// An analysis asked in `askedIn`, made and finished with these findings, `focus` on the ones marked.
async function analyzed(askedIn: string | null, findings: Array<NewFinding & { focus?: boolean }>, focus: string | null = null): Promise<void> {
  const key = { repo: REPO, pr, headSha: HEAD };
  await requestPresentation(db!, { ...key, by: 'ana-dev', source: 'reading', focus, askedIn });
  await claimPresentation(db!, REPO, pr);
  const saved = await saveFindings(db!, { ...key, origin: 'reading', findings, lineText: lineTextIn(FILES) });
  const left = saved.ids.filter((id): id is string => id !== null);
  const onFocus = saved.ids.filter((id, i): id is string => id !== null && findings[i]!.focus === true);
  const data: Presentation = { summary: [], files: [], findings, questions: [], dropped: [], left, onFocus };
  await finishPresentation(db!, key, { data, source: 'reading' });
}

describe('what ronin says when an analysis ends, in words', () => {
  it('says how many it left, the possible errors first and how many are about what was asked', () => {
    // Arrange
    const first = { id: 'x', path: 'src/cart/coupon.ts', line: 3 };

    // Act
    const said = [
      findingsLeftText({ count: 3, first, bugs: [first, { ...first, line: 9 }], focus: 'los cupones', onFocus: 1 }),
      findingsLeftText({ count: 1, first, bugs: [], focus: 'las fechas', onFocus: 0 }),
      findingsLeftText({ count: 0, bugs: [] }),
      findingsLeftText({ count: 0, bugs: [], error: 'el agente no respondió' }),
    ];

    // Assert
    expect(said).toEqual([
      'Quedan 3 hallazgos en el diff. Primero, 2 posibles errores: coupon.ts:3, coupon.ts:9. 1 tiene que ver con los cupones.',
      'Queda 1 hallazgo en el diff. Ninguno tiene que ver con las fechas.',
      'No hay nada que merezca un hallazgo.',
      'No se pudo analizar el pull request: el agente no respondió',
    ]);
  });

  it('says what an analysis of the new commits did to the findings (#1149, part 4)', () => {
    // Arrange
    const first = { id: 'x', path: 'src/cart/coupon.ts', line: 3 };

    // Act
    const said = [
      findingsLeftText({ count: 1, first, bugs: [first], commits: 1, fixed: 1, still: 1 }),
      findingsLeftText({ count: 0, bugs: [], commits: 2, fixed: 2, still: 0 }),
      findingsLeftText({ count: 0, bugs: [], commits: 1, fixed: 0, still: 0 }),
    ];

    // Assert
    expect(said).toEqual([
      'Se analizó 1 commit: 1 resuelto, 1 sigue, 1 nuevo. Primero, un posible error: coupon.ts:3.',
      'Se analizaron 2 commits: 2 resueltos.',
      'Se analizó 1 commit: sin cambios en los hallazgos.',
    ]);
  });
});

describe.skipIf(!TEST_DATABASE_URL)('what ronin says when an analysis asked in the chat ends', () => {
  let drop: () => Promise<void>;

  beforeAll(async () => {
    const made = await testDb();
    db = made.db;
    drop = made.drop;
  });

  afterAll(async () => {
    await drop();
  });

  beforeEach(() => {
    pr++;
  });

  const conversationOf = () => openConversation(db!, REPO, { item: `${REPO}#${pr}`, kind: 'change', related: [] });
  const said = async (id: string) => (await listMessages(db!, id, 'ana-dev')).messages;

  it('says once, in the conversation that asked, how many it left, with the possible errors first', async () => {
    // Arrange
    const conversation = await conversationOf();
    await analyzed(conversation.id, [{ ...BUG, focus: true }, RISK], 'los cupones');

    // Act
    await noteAnalysis(REPO, pr);
    await noteAnalysis(REPO, pr);

    // Assert
    const messages = await said(conversation.id);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({
      kind: 'ronin',
      status: 'done',
      text: 'Quedan 2 hallazgos en el diff. Primero, un posible error: coupon.ts:3. 1 tiene que ver con los cupones.',
      event: {
        code: 'findings-left',
        data: { count: 2, first: { path: 'src/cart/coupon.ts', line: 3 }, bugs: [{ path: 'src/cart/coupon.ts', line: 3 }], focus: 'los cupones', onFocus: 1 },
      },
    });
  });

  it('says nothing while it is made, nor for an analysis nobody asked for in the chat', async () => {
    // Arrange
    const conversation = await conversationOf();
    await requestPresentation(db!, { repo: REPO, pr, headSha: HEAD, by: 'ana-dev', source: 'reading', askedIn: conversation.id });

    // Act
    await noteAnalysis(REPO, pr);
    pr++;
    const own = await conversationOf();
    await analyzed(null, [BUG]);
    await noteAnalysis(REPO, pr);

    // Assert
    expect(await said(conversation.id)).toEqual([]);
    expect(await said(own.id)).toEqual([]);
  });

  it('says why it could not', async () => {
    // Arrange
    const conversation = await conversationOf();
    await requestPresentation(db!, { repo: REPO, pr, headSha: HEAD, by: 'ana-dev', source: 'reading', askedIn: conversation.id });
    await failPresentations(db!, REPO, pr, 'el agente no respondió');

    // Act
    await noteAnalysis(REPO, pr);

    // Assert
    expect((await said(conversation.id)).map((m) => m.text)).toEqual(['No se pudo analizar el pull request: el agente no respondió']);
  });
});
