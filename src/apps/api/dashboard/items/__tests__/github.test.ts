import { describe, it, expect, vi, beforeEach, type MockInstance } from 'vitest';
import type { FakeIssues } from '@platform/integrations/fakes/issues.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';

// The PRs come from the code contract (#970), and the issues, open and
// closed, from the issues contract: the fakes.
const { fakeRepoCode, fakeRepoIssues, issueNumbered, keyedWorkspace, openPr } = await import('./fake-code.js');
const repo = vi.hoisted(() => ({ code: null as unknown, issues: null as unknown }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => repo.code }));
vi.mock('@platform/integrations/registry/issues-of.js', () => ({ issuesOf: async () => repo.issues }));
// The GitHub issues of the code, for a workspace on Linear (numbered-issues.ts).
const registry = vi.hoisted(() => ({ resolve: async (_id: string): Promise<unknown> => null }));
vi.mock('@platform/integrations/registry/registry.js', () => ({ connectionRegistry: () => ({ resolve: (id: string) => registry.resolve(id) }) }));
vi.mock('@platform/state/local-state.js', () => ({ getBlocks: async () => ({}), getOwnApprovals: async () => ({}), approvedHere: () => false }));
vi.mock('@platform/db/db.js', () => ({ getDb: () => ({}) }));
// ronin's works come from the model (#501, B5): works.ts, tested against the database.
const modelWorks = vi.fn();
vi.mock('../works.js', () => ({ modelWorks: (...args: unknown[]) => modelWorks(...args) }));
const listPreviewStates = vi.fn();
vi.mock('@domains/previews/preview.js', () => ({ listPreviewStates: () => listPreviewStates() }));

const { linkPrs, noteChange, repoGithub, resetGithubCache } = await import('../github.js');
const { setBranchNames, clearBranchNames } = await import('@platform/git/branch-names.js');

const ENTRY = { productRepo: 'acme/product', productRepoPath: '/tmp/x' };
const WORK_879 = {
  id: 'acme/product#879',
  key: 'acme/product#879',
  number: 879,
  title: 'Validar stock',
  url: 'u',
  status: 'in-progress' as const,
  slices: [
    { index: 0, title: 'Reserva', checked: true, prNumber: 881 },
    { index: 1, title: 'Validar', checked: false, prNumber: null },
  ],
};

let fake: ReturnType<typeof fakeRepoCode>['fake'];
let tracker: ReturnType<typeof fakeRepoIssues>['fake'];
// The open issues' read: how many times the repo was read from GitHub.
let listOpenIssues: MockInstance<FakeIssues['openWorks']>;

beforeEach(() => {
  ({ fake, code: repo.code } = fakeRepoCode('acme/product'));
  ({ fake: tracker, issues: repo.issues } = fakeRepoIssues('acme/product'));
  resetGithubCache();
  modelWorks.mockReset().mockResolvedValue([WORK_879]);
  issueNumbered(tracker, 405, { title: 'Otro' });
  issueNumbered(tracker, 879, { title: 'Validar stock' });
  listOpenIssues = vi.spyOn(tracker, 'openWorks');
  listPreviewStates.mockReset().mockResolvedValue([]);
});

describe('repoGithub', () => {
  it('reads how the latest closed issues and PRs closed, and keeps the last read if that read fails (#129)', async () => {
    // Arrange
    const merged = await openPr(fake, 'acme/product', 880, 'ronin/870/slice-1', { title: 'Exportar a Excel' });
    await fake.merge(merged, null);
    await fake.closeChange(await openPr(fake, 'acme/product', 882, 'a-mano', { title: 'Otro intento' }), null);
    tracker.world.close(issueNumbered(tracker, 870, { title: 'Exportar' }), 'completed', 'acme/product#880');
    tracker.world.close(issueNumbered(tracker, 871, { title: 'Importar' }), 'not_planned');
    issueNumbered(tracker, 872, { title: 'Abierto' });

    // Act
    const first = await repoGithub(ENTRY);
    tracker.failures.failNext('closedWorks', new IntegrationError('transient', 'graphql'));
    // A run changed since: read again, now with the tracker failing on the closed ones.
    const again = await repoGithub(ENTRY, Date.now() + 1000);
    resetGithubCache();
    tracker.failures.failNext('closedWorks', new IntegrationError('transient', 'graphql'));
    const fresh = await repoGithub(ENTRY);

    // Assert
    expect(first?.closed).toEqual({ 870: 'completed', 871: 'not_planned', 880: 'merged', 882: 'closed' });
    expect(first?.closedTitles).toEqual({ 870: 'Exportar', 871: 'Importar', 880: 'Exportar a Excel', 882: 'Otro intento' });
    expect(first?.closedBy).toEqual({ 870: 880 });
    expect(again?.closed).toEqual(first?.closed);
    expect(again?.error).toBeUndefined();
    expect(again?.issues).toHaveLength(1);
    // Never read: nothing to keep.
    expect(fresh?.closed).toEqual({});
  });

  it("doesn't read the code's GitHub issues in a workspace on Linear (#1294)", async () => {
    // Arrange
    const workspace = keyedWorkspace('acme/product', repo.code as Parameters<typeof keyedWorkspace>[1]);
    repo.issues = workspace.linear;
    registry.resolve = workspace.resolve;
    issueNumbered(workspace.github, 871, { title: 'Abierto en GitHub' });
    workspace.github.world.close(issueNumbered(workspace.github, 870, { title: 'Exportar' }), 'not_planned');

    // Act
    const read = await repoGithub(ENTRY);

    // Assert
    expect(read?.openIssues).toEqual([]);
    expect(read?.closed).toEqual({});
    expect(read?.closedTitles).toEqual({});
  });

  it("lists ronin's works from the model, read again on every call while GitHub's read is fresh", async () => {
    const now = Date.now();
    const first = await repoGithub(ENTRY, 0, now);
    modelWorks.mockResolvedValue([]);

    const after = await repoGithub(ENTRY, 0, now + 1000);

    expect(first?.issues).toEqual([WORK_879]);
    expect(after?.issues).toEqual([]);
    expect(listOpenIssues).toHaveBeenCalledTimes(1);
    expect(modelWorks).toHaveBeenCalledWith(expect.anything(), 'acme/product');
  });

  it('still answers when the model cannot be read: without works, and says so in the log', async () => {
    modelWorks.mockRejectedValue(new Error('connection refused'));

    const data = await repoGithub(ENTRY);

    expect(data?.issues).toEqual([]);
    expect(data?.openIssues).toHaveLength(2);
  });

  it('reuses a read while it is fresh, and reads again once a run changed after it', async () => {
    const now = Date.now();
    await repoGithub(ENTRY, 0, now);
    await repoGithub(ENTRY, 0, now + 1000);
    expect(listOpenIssues).toHaveBeenCalledTimes(1);

    // A run ended after the read: the next call serves the old read and starts a new one.
    await repoGithub(ENTRY, now + 60_000, now + 2000);
    await vi.waitFor(() => expect(listOpenIssues).toHaveBeenCalledTimes(2));
  });

  it("doesn't hold the board for the repo's first read: what ronin has, then GitHub's part", async () => {
    // Arrange
    let land = () => {};
    const slow = new Promise<void>((resolve) => (land = resolve));
    listOpenIssues.mockImplementationOnce(async () => {
      await slow;
      return [];
    });

    // Act
    const early = await repoGithub(ENTRY, 0, Date.now(), { firstWaitMs: 5 });
    land();
    const whole = await repoGithub(ENTRY);

    // Assert
    expect(early).toMatchObject({ reading: true, fetchedAt: '', prs: [], issues: [WORK_879] });
    expect(whole?.reading).toBeUndefined();
    expect(whole?.fetchedAt).not.toBe('');
    expect(listOpenIssues).toHaveBeenCalledTimes(1);
  });

  it('reads the previews again on every call, while the GitHub read is still fresh', async () => {
    const now = Date.now();
    const preview = { prNumber: 881, appName: 'web', sha: 'abc', url: 'https://h:20001' };
    listPreviewStates.mockResolvedValue([{ ...preview, preparing: true }]);
    expect((await repoGithub(ENTRY, 0, now))?.previews).toEqual([{ prNumber: 881, appName: 'web', url: 'https://h:20001', sha: 'abc', preparing: true }]);
    // Its data got ready: the next poll says so, without asking GitHub again.
    listPreviewStates.mockResolvedValue([preview]);
    expect((await repoGithub(ENTRY, 0, now + 1000))?.previews).toEqual([{ prNumber: 881, appName: 'web', url: 'https://h:20001', sha: 'abc' }]);
    // A commit it couldn't follow in place.
    const held = { sha: 'def', reason: 'cambió el ronin.app.json' };
    listPreviewStates.mockResolvedValue([{ ...preview, status: 'up', held }]);
    expect((await repoGithub(ENTRY, 0, now + 2000))?.previews?.[0]).toMatchObject({ sha: 'abc', held });
    expect(listOpenIssues).toHaveBeenCalledTimes(1);
  });

  it('keeps the last good read when GitHub fails, with the error', async () => {
    await repoGithub(ENTRY);
    listOpenIssues.mockRejectedValueOnce(new Error('HTTP 502: Bad Gateway\nmore'));
    await repoGithub(ENTRY, Date.now() + 60_000);
    await vi.waitFor(async () => expect((await repoGithub(ENTRY))?.error).toBe('HTTP 502: Bad Gateway'));
    expect((await repoGithub(ENTRY))?.issues).toHaveLength(1);
  });

  it('reads every open issue too, and the issue each PR belongs to', async () => {
    // Arrange
    await openPr(fake, 'acme/product', 881, 'ronin/879/slice-1');
    await openPr(fake, 'acme/product', 910, 'feat/actualizar', { body: 'Closes #405' });

    // Act
    const data = await repoGithub(ENTRY);

    // Assert
    expect(data?.openIssues.map((i) => i.number)).toEqual([879, 405]);
    expect(data?.prIssue).toEqual({ 881: 879, 910: 405 });
  });

  it('lists the open PRs from the code contract, with their checks, as the sidebar shows them', async () => {
    // Arrange
    const ref = await openPr(fake, 'acme/product', 912, 'feat/stock', { title: 'Stock', draft: true });
    fake.world.setCheck(ref, 'test', 'failure');
    fake.world.setCheck(ref, 'lint', 'skipped');
    fake.world.setMergeable(ref, false);

    // Act
    const data = await repoGithub(ENTRY);

    // Assert
    expect(data?.prs).toEqual([
      {
        number: 912,
        title: 'Stock',
        url: expect.any(String),
        author: 'ronin[bot]',
        isDraft: true,
        headRefName: 'feat/stock',
        baseRefName: 'main',
        reviewDecision: '',
        checks: [
          { name: 'test', outcome: 'failed' },
          { name: 'lint', outcome: 'passed' },
        ],
        mergeable: 'CONFLICTING',
        headRefOid: expect.any(String),
      },
    ]);
  });
});

describe('linkPrs', () => {
  const issues = [{ number: 844, slices: [{ index: 0, title: 's', checked: false, prNumber: 849 }] }];
  const open = new Set([844, 405, 228, 788]);

  it("links a ronin slice to its issue, then by what the PR closes, then by its branch's number", () => {
    expect(
      linkPrs(
        [
          { number: 849, headRefName: 'ronin/844/slice-1' },
          { number: 910, headRefName: 'feat/actualizar-claude-md' },
          { number: 920, headRefName: 'feat/405-algo' },
          { number: 921, headRefName: 'valeria/228/slice-12' },
        ],
        { 910: [788] },
        issues,
        open,
      ),
    ).toEqual({ 849: 844, 910: 788, 920: 405, 921: 228 });
  });

  it('leaves out a PR with no open issue to belong to', () => {
    expect(
      linkPrs(
        [
          { number: 722, headRefName: 'feat/product-image-tag-scanner' },
          { number: 911, headRefName: 'ronin/exploration/2026-10-16' },
          { number: 930, headRefName: 'fix/999-cerrado' },
        ],
        { 930: [999] },
        issues,
        open,
      ),
    ).toEqual({});
  });

  it("doesn't take the number of a work's key in its branch as an issue (#1000)", () => {
    // Arrange
    const prs = [
      { number: 950, headRefName: 'ronin/san-30/slice-1' },
      { number: 951, headRefName: 'feat/san-405-algo' },
    ];

    // Act
    const links = linkPrs(prs, {}, issues, new Set([...open, 30]));

    // Assert
    expect(links).toEqual({});
  });

  it('leaves a PR of a work of another tracker with its work, whatever it closes (#1000)', () => {
    // Arrange
    const works = [...issues, { slices: [{ index: 0, title: 's', checked: false, prNumber: 952 }], prs: [953] }];
    const prs = [
      { number: 952, headRefName: 'ronin/san-30/slice-1' },
      { number: 953, headRefName: 'ronin/san-30/spec' },
    ];

    // Act
    const links = linkPrs(prs, { 952: [405] }, works, open);

    // Assert
    expect(links).toEqual({});
  });

  it("reads a renamed branch by ronin's name for it (#991)", () => {
    // Arrange
    setBranchNames('acme/product', { 'ronin/san-30/slice-1': '30-validar-stock' });

    // Act
    const links = linkPrs([{ number: 954, headRefName: '30-validar-stock' }], {}, issues, new Set([30]), 'acme/product');

    // Assert
    expect(links).toEqual({});
    clearBranchNames();
  });
});

describe("a pull request read for its page, in the repo's list", () => {
  it('takes its checks and its state without reading the repo again', async () => {
    // Arrange
    const ref = await openPr(fake, 'acme/product', 881, 'ronin/879/slice-1');
    const before = await repoGithub(ENTRY);
    const change = await fake.getChange(ref);

    // Act
    await noteChange(ENTRY, { ...change, checks: [{ name: 'ci', state: 'success' }], mergeable: false });
    const checked = await repoGithub(ENTRY);
    await noteChange(ENTRY, { ...change, state: 'merged' });
    const merged = await repoGithub(ENTRY);
    // A read from before the merge that lands after it.
    await noteChange(ENTRY, change);
    const late = await repoGithub(ENTRY);

    // Assert
    expect(before?.prs[0]?.checks).toEqual([]);
    expect(checked?.prs[0]).toMatchObject({ number: 881, checks: [{ name: 'ci', outcome: 'passed' }], mergeable: 'CONFLICTING' });
    expect([merged?.prs, merged?.closed?.[881], late?.prs]).toEqual([[], 'merged', []]);
    expect(listOpenIssues).toHaveBeenCalledOnce();
  });
});
