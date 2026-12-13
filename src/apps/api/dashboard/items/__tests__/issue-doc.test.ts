import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RepoCode } from '@platform/integrations/registry/code-of.js';
import type { RepoIssues } from '@platform/integrations/registry/issues-of.js';

// An issue of the repo by its number, by the issues contract (#970): the
// fake tracker and the fake code integration, as issuesOf and codeOf give them.
const repos = vi.hoisted(() => ({ code: null as unknown as RepoCode, issues: null as unknown as RepoIssues }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({
  codeOf: async () => repos.code,
  personIdentity: async (login: string) => ({ id: `u-${login}`, login }),
}));
vi.mock('@platform/integrations/registry/issues-of.js', () => ({ issuesOf: async () => repos.issues }));

const { fakeRepoCode, fakeRepoIssues, issueNumbered, openPr } = await import('./fake-code.js');
const { itemKindOf, readIssueDoc, workNumber } = await import('../issue-doc.js');
const { closeIssueAs, commentOnIssueAs, createIssueAs } = await import('../issue-writes.js');

const REPO = 'acme/product';
const ANA = { id: 'u-ana', login: 'ana' };

let tracker: ReturnType<typeof fakeRepoIssues>['fake'];
let code: ReturnType<typeof fakeRepoCode>['fake'];

beforeEach(() => {
  ({ fake: tracker, issues: repos.issues } = fakeRepoIssues(REPO));
  ({ fake: code, code: repos.code } = fakeRepoCode(REPO));
});

describe('readIssueDoc', () => {
  it('reads the issue as the page shows it: who opened it, when, how it closed and its comments', async () => {
    // Arrange
    const ref = issueNumbered(tracker, 844, { title: 'Pedidos', body: 'El total', by: ANA });
    tracker.world.comment(ref, 'Va con IVA', { id: 'u-beto', login: 'beto' });
    tracker.world.close(ref, 'not_planned');
    const work = await tracker.get(ref);

    // Act
    const doc = await readIssueDoc(REPO, 844);

    // Assert
    expect(doc).toMatchObject({
      number: 844,
      title: 'Pedidos',
      body: 'El total',
      author: 'ana',
      createdAt: work.createdAt.toISOString(),
      state: 'CLOSED',
      stateReason: 'NOT_PLANNED',
      labels: [],
      comments: [{ author: 'beto', body: 'Va con IVA' }],
    });
  });

  it('says nothing where the tracker does not number its works by repo', async () => {
    // Arrange
    repos.issues = { ...repos.issues, work: () => null };

    // Act
    const doc = await readIssueDoc(REPO, 844);

    // Assert
    expect(doc).toBeNull();
  });
});

describe('itemKindOf', () => {
  it('tells a PR from an issue by its number, and neither from a number nobody has', async () => {
    // Arrange
    await openPr(code, REPO, 849, 'ronin/844/slice-2');
    issueNumbered(tracker, 844, { title: 'Pedidos' });

    // Act
    const kinds = await Promise.all([849, 844, 900].map((n) => itemKindOf(REPO, n)));

    // Assert
    expect(kinds).toEqual(['pr', 'issue', null]);
  });
});

describe('workNumber', () => {
  it("is the number whose ref is the work's, and none for another tracker's key", async () => {
    // Arrange
    const ref = issueNumbered(tracker, 12, { title: 'Pedidos' });
    const work = await tracker.get(ref);

    // Act
    const numbered = workNumber(repos.issues, work);
    const other = workNumber({ work: () => null }, work);

    // Assert
    expect([numbered, other]).toEqual([12, null]);
  });
});

describe('what a person writes on an issue', () => {
  it('comments, closes not planned and creates as the person', async () => {
    // Arrange
    const ref = issueNumbered(tracker, 844, { title: 'Pedidos' });

    // Act
    await commentOnIssueAs('ana', REPO, 844, 'Ya no hace falta');
    const closed = await closeIssueAs('ana', REPO, 844);
    const created = await createIssueAs('ana', REPO, { title: 'El recibo', body: 'Con el total' });

    // Assert
    expect(tracker.world.comments(ref)).toEqual([expect.objectContaining({ body: 'Ya no hace falta', author: ANA })]);
    expect(await tracker.get(ref)).toMatchObject({ status: 'closed', closedReason: 'not_planned' });
    expect(closed.url).toBe((await tracker.get(ref)).url);
    expect(await tracker.get(tracker.workRef({ repo: REPO }, created.number))).toMatchObject({ title: 'El recibo', url: created.url });
    expect(tracker.world.createdBy(tracker.workRef({ repo: REPO }, created.number))).toEqual(ANA);
  });

  it('says it cannot write on an issue where the tracker does not number its works by repo', async () => {
    // Arrange
    repos.issues = { ...repos.issues, work: () => null };

    // Act
    const writing = commentOnIssueAs('ana', REPO, 844, 'Hola');

    // Assert
    await expect(writing).rejects.toThrow('no se puede escribir desde aquí');
  });
});
