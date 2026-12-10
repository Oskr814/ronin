import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useTestDb } from '@platform/db/use-test-db.js';

// The tracker's name is read from the database (#831).
useTestDb([]);

const getDiscussion = vi.fn();
// The page's one query (#368), made of what each half reads.
vi.mock('@platform/github/github.js', () => ({
  getItemDiscussions: async (issue?: number, pr?: number) => ({
    ...(issue !== undefined ? { issue: await getDiscussion('issue', issue) } : {}),
    ...(pr !== undefined ? { pr: await getDiscussion('pr', pr) } : {}),
  }),
}));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
// A work of another tracker is read by the issues contract (#501, B5b): the fake.
const { FakeIssues } = await import('@platform/integrations/fakes/issues.js');
const tracker = vi.hoisted(() => ({ issues: null as unknown }));
vi.mock('@platform/integrations/registry/registry.js', () => ({ resolveIntegration: async () => tracker.issues }));

const { addDetailComment, expireDetails, itemDetail, movingPr, previewPrOf, resetDetailCache, resolveItem } = await import('../detail.js');

const ENTRY = { productRepo: 'acme/product', productRepoPath: '/tmp/x' };

const pr = (number: number, headRefName: string) => ({
  number,
  title: `PR ${number}`,
  url: '',
  author: 'ronin-agent',
  isDraft: false,
  headRefName,
  baseRefName: 'main',
  reviewDecision: '' as const,
  checks: [],
});
const GH = {
  repo: 'acme/product',
  fetchedAt: '',
  previews: [],
  blocks: {},
  openIssues: [],
  prIssue: {},
  issues: [
    {
      number: 844,
      title: 'Pedidos',
      url: '',
      status: 'in-progress' as const,
      id: 'acme/product#844',
      key: 'acme/product#844',
      slices: [
        { index: 0, title: 'Columnas', checked: true, prNumber: 801 },
        { index: 1, title: 'Endpoint', checked: false, prNumber: 849 },
        { index: 2, title: 'Pestaña', checked: false, prNumber: null },
      ],
    },
  ],
  prs: [pr(849, 'ronin/844/slice-2'), pr(860, 'ronin/700/slice-1'), pr(870, 'feature/a-mano')],
};

const discussion = (number: number, comments = 0) => ({
  number,
  title: `#${number}`,
  body: 'cuerpo',
  author: 'Oskr814',
  createdAt: '',
  url: '',
  state: 'OPEN',
  comments: Array.from({ length: comments }, (_, i) => ({ author: 'a', body: `c${i}`, createdAt: '', url: '' })),
});

beforeEach(() => {
  resetDetailCache();
  getDiscussion.mockReset().mockImplementation(async (_kind: string, number: number) => discussion(number, 3));
});

describe('movingPr', () => {
  const slice = (prNumber: number | null) => ({ index: 0, title: 'Tarea', checked: false, prNumber });

  it("opens a work on its open slice's PR, else its open spec's", () => {
    // Act
    const bySlice = movingPr({ slices: [slice(30), slice(31)], prs: [20] }, new Set([20, 31]));
    const bySpec = movingPr({ slices: [slice(null)], prs: [20] }, new Set([20]));

    // Assert
    expect([bySlice, bySpec]).toEqual([31, 20]);
  });

  it("keeps its spec's merged PR while it plans, until a slice has one (#772)", () => {
    // Act
    const planning = movingPr({ slices: [slice(null)], prs: [20] }, new Set());
    const between = movingPr({ slices: [slice(30), slice(null)], prs: [20] }, new Set());

    // Assert
    expect([planning, between]).toEqual([20, undefined]);
  });
});

describe('resolveItem', () => {
  it("brings an issue's open slice PR", () => {
    expect(resolveItem(844, GH)).toEqual({ kind: 'issue', number: 844, pr: 849 });
  });

  it("brings a ronin issue's PR before its slices list it, by the PR linked to it (#503)", () => {
    const gh = { ...GH, issues: [{ ...GH.issues[0], number: 700, slices: [] }], prIssue: { 860: 700 } };

    const ref = resolveItem(700, gh);

    expect(ref).toEqual({ kind: 'issue', number: 700, pr: 860 });
  });

  it("brings a slice PR's tracking issue, from the checklist or else from its branch", () => {
    expect(resolveItem(849, GH)).toEqual({ kind: 'pr', number: 849, issue: 844 });
    expect(resolveItem(860, GH)).toEqual({ kind: 'pr', number: 860, issue: 700 });
    expect(resolveItem(870, GH)).toEqual({ kind: 'pr', number: 870 });
  });

  it("brings a merged slice PR's issue, from the checklist", () => {
    expect(resolveItem(801, GH)).toEqual({ kind: 'pr', number: 801, issue: 844 });
  });

  it("resolves anyone's open issue with its PR, and a PR with the issue it belongs to (#100)", () => {
    const gh = {
      ...GH,
      openIssues: [{ number: 405, title: 'Excel', url: '', labels: [] }],
      prs: [...GH.prs, pr(920, 'feat/405-excel')],
      prIssue: { 920: 405 },
    };
    expect(resolveItem(405, gh)).toEqual({ kind: 'issue', number: 405, pr: 920 });
    expect(resolveItem(920, gh)).toEqual({ kind: 'pr', number: 920, issue: 405 });
  });

  it('brings a closed issue with the PR that closed it', () => {
    const gh = { ...GH, closedBy: { 555: 560 } };

    expect(resolveItem(555, gh, 'issue')).toEqual({ kind: 'issue', number: 555, pr: 560 });
    expect(resolveItem(555, gh)).toEqual({ kind: 'issue', number: 555, pr: 560 });
  });

  it("falls back to what the item's runs say it is, and to nothing without them", () => {
    expect(resolveItem(12, GH, 'pr')).toEqual({ kind: 'pr', number: 12 });
    expect(resolveItem(12, GH)).toBeNull();
    expect(resolveItem(12, undefined, 'issue')).toEqual({ kind: 'issue', number: 12 });
  });
});

describe('previewPrOf', () => {
  const up = (prNumber: number) => ({ prNumber, appName: 'webapp', url: 'https://h:20001', sha: 'abc' });

  it("finds a PR's own preview, and none when it has none up", () => {
    const gh = { ...GH, previews: [up(870)] };

    expect(previewPrOf({ kind: 'pr', number: 870 }, gh)).toBe(870);
    expect(previewPrOf({ kind: 'pr', number: 849 }, gh)).toBeUndefined();
    expect(previewPrOf({ kind: 'pr', number: 870 }, undefined)).toBeUndefined();
  });

  it("finds an issue's on its moving PR, one of its slices or a PR that closes it", () => {
    const moving = previewPrOf({ kind: 'issue', number: 844, pr: 849 }, { ...GH, previews: [up(849)] });
    const slice = previewPrOf({ kind: 'issue', number: 844 }, { ...GH, previews: [up(801)] });
    const closing = previewPrOf({ kind: 'issue', number: 405 }, { ...GH, prIssue: { 920: 405 }, previews: [up(920)] });

    expect([moving, slice, closing]).toEqual([849, 801, 920]);
  });
});

describe('itemDetail', () => {
  it('reads both halves, each with its own comments', async () => {
    const detail = await itemDetail(ENTRY, { kind: 'pr', number: 849, issue: 844 });
    expect(getDiscussion).toHaveBeenCalledWith('issue', 844);
    expect(getDiscussion).toHaveBeenCalledWith('pr', 849);
    expect(detail.pr?.comments).toHaveLength(3);
    expect(detail.issue?.comments).toHaveLength(3);
  });

  it("brings the issue's Linear issue, also on a PR's page", async () => {
    const linkback = {
      author: 'linear-code',
      body: '<!-- linear-linkback -->\n<p><a href="https://linear.app/northwind/issue/ENG-214/slug">ENG-214</a></p>',
      createdAt: '',
      url: '',
    };
    getDiscussion.mockImplementation(async (kind: string, number: number) => ({ ...discussion(number), comments: kind === 'issue' ? [linkback] : [] }));
    const detail = await itemDetail(ENTRY, { kind: 'pr', number: 849, issue: 844 });
    expect(detail.linear).toEqual({ id: 'ENG-214', url: 'https://linear.app/northwind/issue/ENG-214/slug' });
  });

  it('has no Linear issue when the issue has no linkback', async () => {
    expect(await itemDetail(ENTRY, { kind: 'issue', number: 844 })).not.toHaveProperty('linear');
  });

  it("brings the questions of the PR's description, with their options, also on its issue's page", async () => {
    const body = '## Preguntas\n1. ¿Se cobra el envío?\n   <!-- ronin:opciones ["Sí", "No"] -->\n';
    getDiscussion.mockImplementation(async (kind: string, number: number) => ({ ...discussion(number), ...(kind === 'pr' ? { body } : {}) }));
    expect((await itemDetail(ENTRY, { kind: 'issue', number: 844, pr: 849 })).questions).toEqual([{ text: '¿Se cobra el envío?', options: ['Sí', 'No'] }]);
    resetDetailCache();
    expect(await itemDetail(ENTRY, { kind: 'issue', number: 844 })).not.toHaveProperty('questions');
  });

  it("brings the issue's questions, its body's and the ones ronin asked in a comment, apart from the PR's (#660)", async () => {
    const ask = (q: string) => `## Preguntas\n1. ¿${q}?\n   <!-- ronin:opciones ["Sí", "No"] -->\n`;
    getDiscussion.mockImplementation(async (kind: string, number: number) => ({
      ...discussion(number),
      ...(kind === 'issue'
        ? {
            body: `El pedido.\n\n${ask('Cuentan los pacientes')}`,
            comments: [{ author: 'ronin-bot', body: ask('Se excluyen los demo'), createdAt: '', url: '' }],
          }
        : {}),
    }));

    const detail = await itemDetail(ENTRY, { kind: 'issue', number: 844, pr: 849 });

    expect(detail.issueQuestions?.map((q) => q.text)).toEqual(['¿Cuentan los pacientes?', '¿Se excluyen los demo?']);
    expect(detail).not.toHaveProperty('questions');
  });

  it("keeps a PR's reviews and threads, also on its issue's page", async () => {
    getDiscussion.mockImplementation(async (kind: string, number: number) => ({
      ...discussion(number, 1),
      ...(kind === 'pr'
        ? {
            reviews: [{ author: 'a', body: 'ok', state: 'APPROVED', submittedAt: '' }],
            threads: [{ path: 'a.ts', line: 1, isResolved: false, isOutdated: false, url: '', comments: [] }],
          }
        : {}),
    }));
    const own = await itemDetail(ENTRY, { kind: 'pr', number: 849, issue: 844 });
    expect(own.pr).toMatchObject({ reviews: [{ state: 'APPROVED' }], threads: [{ path: 'a.ts' }] });
    resetDetailCache();
    const other = await itemDetail(ENTRY, { kind: 'issue', number: 844, pr: 849 });
    expect(other.pr).toMatchObject({ reviews: [{ state: 'APPROVED' }], threads: [{ path: 'a.ts' }] });
  });

  it('reuses a read while it is fresh, and reads again once a run changed after it', async () => {
    const now = Date.now();
    await itemDetail(ENTRY, { kind: 'issue', number: 844 }, 0, now);
    await itemDetail(ENTRY, { kind: 'issue', number: 844 }, 0, now + 1000);
    expect(getDiscussion).toHaveBeenCalledTimes(1);

    await itemDetail(ENTRY, { kind: 'issue', number: 844 }, now + 60_000, now + 2000);
    await vi.waitFor(() => expect(getDiscussion).toHaveBeenCalledTimes(2));
  });

  it('keeps the last read with the error when GitHub fails', async () => {
    const now = Date.now();
    await itemDetail(ENTRY, { kind: 'issue', number: 844 }, 0, now);
    getDiscussion.mockRejectedValue(new Error('HTTP 502\nmás detalle'));
    await itemDetail(ENTRY, { kind: 'issue', number: 844 }, now + 60_000, now + 2000);
    await vi.waitFor(async () => {
      const detail = await itemDetail(ENTRY, { kind: 'issue', number: 844 }, 0, now + 3000);
      expect(detail).toMatchObject({ error: 'HTTP 502', issue: { number: 844 } });
    });
  });
});

// #368: after a write, what it changed is read again instead of dropped.
describe('a work of another tracker (#501, B5b)', () => {
  it('reads the work and its last comments by the issues contract, and its moving PR from GitHub', async () => {
    const fake = new FakeIssues();
    tracker.issues = fake;
    const ref = fake.world.createWork({ title: 'El total', body: 'Que sume el envío' });
    fake.world.comment(ref, 'Falta el envío', { id: 'u-ana', login: 'ana' });

    const detail = await itemDetail(ENTRY, { kind: 'work', id: 'tienda/ENG-12', key: 'ENG-12', tracker: ref, pr: 849 });

    expect(detail.work).toMatchObject({ title: 'El total', body: 'Que sume el envío', status: 'open', comments: [{ author: 'ana', body: 'Falta el envío' }] });
    expect(detail.issue).toBeUndefined();
    expect(detail.pr?.number).toBe(849);
    expect(getDiscussion).toHaveBeenCalledWith('pr', 849);
    expect(getDiscussion).not.toHaveBeenCalledWith('issue', expect.anything());
  });

  it("previews its slices' PR", () => {
    const gh = {
      ...GH,
      issues: [{ ...GH.issues[0], id: 'tienda/ENG-12', key: 'ENG-12', number: undefined }],
      previews: [{ prNumber: 849, appName: 'web', url: '', sha: 'a' }],
    };

    expect(previewPrOf({ kind: 'work', id: 'tienda/ENG-12', key: 'ENG-12', tracker: { connectionId: 'c', kind: 'work', id: 'x' } }, gh)).toBe(849);
  });
});

describe('an item page after a write', () => {
  it('has the comment just posted at once, and confirms it with a read nobody waits for', async () => {
    const ref = { kind: 'issue' as const, number: 844, pr: 849 };
    await itemDetail(ENTRY, ref);
    expect(getDiscussion).toHaveBeenCalledTimes(2);
    const comment = { author: 'oskr814', body: 'Ya está', createdAt: '2026-10-23T05:00:00Z', url: 'https://github.com/acme/product/pull/849#issuecomment-9' };
    addDetailComment('acme/product', 849, comment);
    let release = () => {};
    getDiscussion.mockImplementation(
      (_kind: string, number: number) =>
        new Promise((resolve) => {
          release = () => resolve(discussion(number, 3));
        }),
    );
    expireDetails('acme/product', 849);
    const page = await itemDetail(ENTRY, ref);
    expect(page.pr?.comments.at(-1)).toEqual(comment);
    expect(page.issue?.comments).toHaveLength(3);
    release();
  });

  it('makes the writer wait for the read that started with the write, and only for the item written to', async () => {
    const ref = { kind: 'issue' as const, number: 844, pr: 849 };
    const other = { kind: 'pr' as const, number: 870 };
    await itemDetail(ENTRY, ref);
    await itemDetail(ENTRY, other);
    getDiscussion.mockClear().mockImplementation(async (_kind: string, number: number) => ({ ...discussion(number, 3), title: 'después' }));
    expireDetails('acme/product', 844, { wait: true });
    expect((await itemDetail(ENTRY, ref)).issue?.title).toBe('después');
    expect(getDiscussion).toHaveBeenCalledTimes(2);
    expect((await itemDetail(ENTRY, other)).pr?.title).toBe('#870');
  });
});
