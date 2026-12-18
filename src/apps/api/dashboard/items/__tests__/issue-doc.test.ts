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
// The GitHub issues of the code, for a workspace on Linear (numbered-issues.ts).
const registry = vi.hoisted(() => ({ resolve: async (_id: string): Promise<unknown> => null }));
vi.mock('@platform/integrations/registry/registry.js', () => ({ connectionRegistry: () => ({ resolve: (id: string) => registry.resolve(id) }) }));

const { fakeRepoCode, fakeRepoIssues, issueNumbered, keyedWorkspace, openPr } = await import('./fake-code.js');
const { itemKindOf, readIssueDoc, workNumber } = await import('../issue-doc.js');
const { closeIssueAs, commentOnIssueAs, createIssueAs, findCreatedAs } = await import('../issue-writes.js');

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
      comments: [{ author: 'beto', body: 'Va con IVA' }],
    });
  });

  it("reads the GitHub issue of the code in a workspace on Linear, and says nothing where there's none", async () => {
    // Arrange
    const workspace = keyedWorkspace(REPO, repos.code);
    repos.issues = workspace.linear;
    registry.resolve = workspace.resolve;
    issueNumbered(workspace.github, 26, { title: 'Del portal', by: ANA });

    // Act
    const doc = await readIssueDoc(REPO, 26);
    repos.code = { ...repos.code, integration: 'gitlab' };
    const none = await readIssueDoc(REPO, 26);

    // Assert
    expect(doc).toMatchObject({ number: 26, title: 'Del portal', author: 'ana', state: 'OPEN' });
    expect(none).toBeNull();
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

  it("opens a GitHub issue by its number in a workspace on Linear, from the code's GitHub", async () => {
    // Arrange
    const workspace = keyedWorkspace(REPO, repos.code);
    repos.issues = workspace.linear;
    registry.resolve = workspace.resolve;
    issueNumbered(workspace.github, 26, { title: 'Del portal' });

    // Act
    const kinds = await Promise.all([26, 900].map((n) => itemKindOf(REPO, n)));

    // Assert
    expect(kinds).toEqual(['issue', null]);
  });
});

describe('workNumber', () => {
  it("is the number whose ref is the work's, and none for another tracker's key", async () => {
    // Arrange
    const ref = issueNumbered(tracker, 12, { title: 'Pedidos' });
    const work = await tracker.get(ref);

    // Act
    const numbered = workNumber({ ref: (n) => tracker.workRef({ repo: REPO }, n) }, work);
    const other = workNumber({ ref: () => ({ connectionId: 'conn-linear', kind: 'work', id: 'ENG-12' }) }, work);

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

  it('finds the same issue the person made since a time, for a retry not to make it again (#959)', async () => {
    // Arrange
    const created = await createIssueAs('ana', REPO, { title: 'El recibo', body: 'Con el total' });
    const at = (await tracker.get(tracker.workRef({ repo: REPO }, created.number))).createdAt.getTime();
    const since = new Date(at - 60_000);

    // Act
    const same = await findCreatedAs('ana', REPO, { title: 'El recibo', body: 'Con el total\n' }, since);
    const otherBody = await findCreatedAs('ana', REPO, { title: 'El recibo', body: 'Sin el total' }, since);
    const someoneElse = await findCreatedAs('luis', REPO, { title: 'El recibo', body: 'Con el total' }, since);
    const later = await findCreatedAs('ana', REPO, { title: 'El recibo', body: 'Con el total' }, new Date(at + 60_000));

    // Assert
    expect(same).toEqual(created);
    expect(otherBody).toBeNull();
    expect(someoneElse).toBeNull();
    expect(later).toBeNull();
  });

  it("writes on the code's GitHub issue in a workspace on Linear, and says not_found where there's none", async () => {
    // Arrange
    const workspace = keyedWorkspace(REPO, repos.code);
    repos.issues = workspace.linear;
    registry.resolve = workspace.resolve;
    const ref = issueNumbered(workspace.github, 26, { title: 'Del portal' });

    // Act
    await commentOnIssueAs('ana', REPO, 26, 'Va con IVA');
    await closeIssueAs('ana', REPO, 26);
    repos.code = { ...repos.code, integration: 'gitlab' };
    const writing = commentOnIssueAs('ana', REPO, 26, 'Hola');

    // Assert
    expect(workspace.github.world.comments(ref)).toEqual([expect.objectContaining({ body: 'Va con IVA', author: ANA })]);
    expect(await workspace.github.get(ref)).toMatchObject({ status: 'closed', closedReason: 'not_planned' });
    await expect(writing).rejects.toMatchObject({ code: 'not_found' });
  });
});
