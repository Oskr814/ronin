import { describe, expect, it, vi } from 'vitest';

const chain = { select: () => chain, where: () => chain, executeTakeFirst: async () => undefined };
vi.mock('@platform/db/db.js', () => ({ getDb: () => ({ selectFrom: () => chain }) }));
vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));
const calls: string[] = [];
// The one replaced is closed by the code contract (#970): the fake.
const { fakeRepoCode, openPr } = await import('./fake-code.js');
const code = vi.hoisted(() => ({ repo: null as unknown as import('@platform/integrations/registry/code-of.js').RepoCode }));
const PERSON = vi.hoisted(() => ({ id: 'u-persona', login: 'persona' }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => code.repo, personIdentity: async () => PERSON }));
vi.mock('@domains/model/linked-changes.js', () => ({
  LinkError: class extends Error {},
  linkPr: vi.fn(),
  unlinkPr: vi.fn(async (_db: unknown, _repo: string, _ref: unknown, n: number) => calls.push(`unlink #${n}`)),
  replacePr: vi.fn(async (_db: unknown, _repo: string, _ref: unknown, old: number, pr: { number: number }) => calls.push(`replace #${old} by #${pr.number}`)),
}));

const { runLinkAction } = await import('../actions/link.js');
const { listActions } = await import('./listed.js');
const { replacePr } = await import('@domains/model/linked-changes.js');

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
const ACTIONS = listActions(REF, GH as never, DETAIL, 'persona');
const ENTRY = { productRepo: REPO } as Parameters<typeof runLinkAction>[0];
const SESSION = { login: 'persona', token: 't' };

describe('runLinkAction', () => {
  it('replacing, closes the one picked as the person with a comment, then links the new one', async () => {
    // Arrange
    calls.length = 0;
    const { fake, code: repo } = fakeRepoCode(REPO);
    code.repo = repo;
    const old = await openPr(fake, REPO, 213, 'fix/213');
    const closed = vi.spyOn(fake, 'closeChange');

    // Act
    await runLinkAction(ENTRY, REF, GH as never, ACTIONS, SESSION, 'replace-pr', { pr: 214, old: 213 });

    // Assert
    expect(calls).toEqual(['replace #213 by #214']);
    expect(closed.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(replacePr).mock.invocationCallOrder[0]!);
    expect((await fake.discussion(old)).comments.map((c) => [c.author?.login, c.body])).toEqual([['persona', 'Se cierra: lo reemplaza #214.']]);
    expect((await fake.getChange(old)).state).toBe('closed');
  });

  it('asks which one when the issue has several, and unlinks the one picked without touching GitHub', async () => {
    calls.length = 0;

    const unpicked = await runLinkAction(ENTRY, REF, GH as never, ACTIONS, SESSION, 'unlink-pr', {}).catch((error: Error) => error.message);
    await runLinkAction(ENTRY, REF, GH as never, ACTIONS, SESSION, 'unlink-pr', { old: 212 });

    expect(unpicked).toBe('Elige cuál.');
    expect(calls).toEqual(['unlink #212']);
  });
});
