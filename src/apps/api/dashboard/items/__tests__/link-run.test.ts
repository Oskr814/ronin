import { describe, expect, it, vi } from 'vitest';

const chain = { select: () => chain, where: () => chain, executeTakeFirst: async () => undefined };
vi.mock('@platform/db/db.js', () => ({ getDb: () => ({ selectFrom: () => chain }) }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
const calls: string[] = [];
vi.mock('@platform/github/github-as-user.js', () => ({
  commentOnIssue: vi.fn(async (_token: string, _repo: string, n: number, body: string) => (calls.push(`comment #${n}: ${body}`), { id: 1, url: '' })),
  closePr: vi.fn(async (_token: string, _repo: string, n: number) => (calls.push(`close #${n}`), { url: '' })),
}));
vi.mock('@domains/model/linked-changes.js', () => ({
  LinkError: class extends Error {},
  linkPr: vi.fn(),
  unlinkPr: vi.fn(async (_db: unknown, _repo: string, _ref: unknown, n: number) => calls.push(`unlink #${n}`)),
  replacePr: vi.fn(async (_db: unknown, _repo: string, _ref: unknown, old: number, pr: { number: number }) => calls.push(`replace #${old} by #${pr.number}`)),
}));

const { runLinkAction } = await import('../actions/link.js');

// Reemplazar and Desvincular un pull request (#956): the one replaced is
// closed on GitHub as the person, with a comment that points to the new
// one, before the model; unlinked, GitHub isn't touched.

const REPO = 'northwind/shoppingcart';
const REF = { kind: 'work' as const, id: 'tienda/APP-123', key: 'APP-123', tracker: { connectionId: 'c-jira', kind: 'work' as const, id: '10042' }, pr: 212 };
const DETAIL = { fetchedAt: '', work: { tracker: 'Jira', key: 'APP-123', title: '', body: '', url: '', status: 'open' as const, stateName: '', comments: [] } };
const pr = (number: number) => ({
  number,
  title: `Cambio ${number}`,
  url: `https://github.com/${REPO}/pull/${number}`,
  author: 'persona',
  isDraft: false,
  headRefName: `fix/${number}`,
  baseRefName: 'main',
  reviewDecision: '' as const,
  checks: [],
});
const work = {
  id: REF.id,
  key: 'APP-123',
  title: '',
  url: '',
  status: 'other' as const,
  slices: [],
  undelegated: true as const,
  prs: [212, 213],
  linked: [
    { number: 212, url: '', state: 'open' as const },
    { number: 213, url: '', state: 'open' as const },
  ],
};
const GH = { repo: REPO, fetchedAt: '', blocks: {}, previews: [], openIssues: [], prIssue: {}, issues: [work], prs: [pr(212), pr(213), pr(214)] };
const ENTRY = { productRepo: REPO } as Parameters<typeof runLinkAction>[0];
const SESSION = { login: 'persona', token: 't' };

describe('runLinkAction', () => {
  it('replacing, closes the one picked on GitHub with a comment, then links the new one', async () => {
    calls.length = 0;

    await runLinkAction(ENTRY, REF, GH as never, DETAIL, SESSION, 'replace-pr', { pr: 214, old: 213 });

    expect(calls).toEqual(['comment #213: Se cierra: lo reemplaza #214.', 'close #213', 'replace #213 by #214']);
  });

  it('asks which one when the issue has several, and unlinks the one picked without touching GitHub', async () => {
    calls.length = 0;

    const unpicked = await runLinkAction(ENTRY, REF, GH as never, DETAIL, SESSION, 'unlink-pr', {}).catch((error: Error) => error.message);
    await runLinkAction(ENTRY, REF, GH as never, DETAIL, SESSION, 'unlink-pr', { old: 212 });

    expect(unpicked).toBe('Elige cuál.');
    expect(calls).toEqual(['unlink #212']);
  });
});
