import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useTestDb } from '@platform/db/use-test-db.js';
import type { WorkTechnical } from '@domains/model/types.js';
import type { PullRequestStatus } from '@domains/model/types.js';
import { fakeRepo, type FakeRepo } from '@domains/model/__tests__/fake-repo.js';

const db = useTestDb(['change_autonomy', 'autonomy_levels', 'pr_findings']);

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
// The repo's code integration, the fake (#970): pull request #41 touches `paths`.
const fake = vi.hoisted(() => ({ repo: null as unknown }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => fake.repo }));
let repo: FakeRepo;
async function touching(paths: string[]): Promise<void> {
  repo = fakeRepo('northwind/shoppingcart');
  fake.repo = repo;
  const files = Object.fromEntries(paths.map((path) => [path, 'antes']));
  repo.code.world.push(repo.project, 'main', files);
  await repo.open({ branch: 'ronin/7/slice-1', files: Object.fromEntries(paths.map((path) => [path, 'después'])), number: 41 });
}
const said = () => repo.code.world.comments(repo.change(41)).map((c) => c.body);
vi.mock('@platform/agents/zones.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/agents/zones.js')>()),
  readZones: async () => [],
}));
const recordOwnApproval = vi.fn(async () => {});
// Its internal review ended on its first head, unless a test says.
let reviews = { reviewed: {} as Record<string, string>, failed: {} as Record<string, string>, unfixed: {} as Record<string, string>, seeded: true };
vi.mock('@platform/state/local-state.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/state/local-state.js')>()),
  recordOwnApproval: (...args: unknown[]) => recordOwnApproval(...(args as [])),
  getInternalReviews: async () => reviews,
}));
vi.mock('@platform/agents/repo-context.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/agents/repo-context.js')>()),
  activeRepo: () => ({ productRepo: 'northwind/shoppingcart', productRepoPath: '/tmp/r', worktreeBasePath: '/tmp/w' }),
}));

const { changeAutonomyStep, changeAutonomyOf, goesOnAlone, changeShadows, settleShadowOnMerge } = await import('../changes.js');
const { levelOf, setLevel } = await import('../levels.js');
const { resolveFinding, saveFindings } = await import('@domains/review/findings/store.js');

const REPO = 'northwind/shoppingcart';
const HOUR = 60 * 60 * 1000;
const technical: WorkTechnical = {
  proposal: {
    files: ['apps/backoffice/src/Orders.tsx'],
    creates: { screen: false, route: false, endpoint: false },
    schema: false,
    dependencies: [],
    integrations: [],
    approach: '',
    ruleDefined: true,
    found: true,
  },
  estimate: { scope: 'A1', reasons: [] },
  app: 'backoffice',
  at: '',
};
const open = (over: Partial<PullRequestStatus> = {}) => ({
  number: 41,
  state: 'OPEN' as const,
  reviewDecision: '' as PullRequestStatus['reviewDecision'],
  headRefOid: 'sha1',
  ...over,
});
const step = (pr = open(), now = new Date('2026-12-05T10:00:00Z'), t = technical) => changeAutonomyStep({ technical: t, issueNumber: 7, pr, now });
const level = (l: 'shadow' | 'tacit' | 'free') => setLevel(db(), { repo: REPO, app: 'backoffice', scope: 'A1', level: l, by: 'oskr814' });

beforeEach(async () => {
  await touching(['apps/backoffice/src/Orders.tsx']);
  recordOwnApproval.mockClear();
  reviews = { reviewed: { 41: 'sha1' }, failed: {}, unfixed: {}, seeded: true };
});

describe('the autonomy of a work change', () => {
  it('leaves a change in review alone, and one without an app', async () => {
    await level('free');

    const review = await step(open(), new Date(), { ...technical, estimate: { scope: 'A2', reasons: [] } });
    const noApp = await step(open(), new Date(), { ...technical, app: null });

    expect([review, noApp]).toEqual(['none', 'none']);
    expect(await changeAutonomyOf(db(), REPO, 41)).toBeNull();
  });

  it("goes by the level fixed for the work, over its scope's", async () => {
    await level('free');

    const decided = await step(open(), new Date(), { ...technical, level: 'review' });

    expect(decided).toBe('none');
    expect(recordOwnApproval).not.toHaveBeenCalled();
  });

  it('in shadow notes what ronin would have done, and whether the person agreed', async () => {
    await level('shadow');

    const first = await step();
    const again = await step();
    const decided = await step(open({ reviewDecision: 'APPROVED' }));

    expect([first, again, decided]).toEqual(['shadow', 'none', 'agreed']);
    expect(await changeAutonomyOf(db(), REPO, 41)).toMatchObject({ level: 'shadow', wouldRelease: true, agreed: true });
    expect(await changeShadows(db(), [REPO])).toEqual([{ repo: REPO, app: 'backoffice', scope: 'A1', pr: 41, agreed: true }]);
    expect(recordOwnApproval).not.toHaveBeenCalled();
  });

  it('in shadow disagrees when the person asks for changes on one ronin would have let go', async () => {
    await level('shadow');
    await step();

    await step(open({ reviewDecision: 'CHANGES_REQUESTED' }));

    expect((await changeAutonomyOf(db(), REPO, 41))?.agreed).toBe(false);
    expect(await levelOf(db(), { repo: REPO, app: 'backoffice', scope: 'A1' })).toBe('shadow');
  });

  it('in shadow, merged without a review, agrees with what ronin would have done', async () => {
    await level('shadow');
    await touching(['apps/backoffice/src/Other.tsx']);
    await step();

    await settleShadowOnMerge(41);

    expect(await changeAutonomyOf(db(), REPO, 41)).toMatchObject({ wouldRelease: false, agreed: false });
  });

  it('free approves the head once the gates pass', async () => {
    await level('free');

    const result = await step();
    const again = await step();

    expect([result, again]).toEqual(['approved', 'none']);
    expect(recordOwnApproval).toHaveBeenCalledWith(41, { sha: 'sha1', by: 'ronin', at: '2026-12-05T10:00:00.000Z' });
  });

  it('tacit waits its window, then approves', async () => {
    await level('tacit');
    const start = new Date('2026-12-05T10:00:00Z');

    const waiting = await step(open(), start);
    const still = await step(open(), new Date(start.getTime() + HOUR));
    const after = await step(open(), new Date(start.getTime() + 25 * HOUR));

    expect([waiting, still, after]).toEqual(['window', 'window', 'approved']);
    expect(said()).toEqual([expect.stringContaining('24 horas')]);
  });

  it('goes back to review when the diff touches what the proposal did not name', async () => {
    await level('free');
    await touching(['apps/backoffice/src/Other.tsx']);

    const result = await step();
    const again = await step();

    expect([result, again]).toEqual(['fallback', 'fallback']);
    expect(said()).toEqual([expect.stringContaining('Queda para revisión')]);
    expect(recordOwnApproval).not.toHaveBeenCalled();
  });

  it('gates a new head again', async () => {
    await level('free');
    await step();

    reviews.reviewed = { 41: 'sha2' };
    const pushed = await step(open({ headRefOid: 'sha2' }));

    expect(pushed).toBe('approved');
    expect(recordOwnApproval).toHaveBeenLastCalledWith(41, expect.objectContaining({ sha: 'sha2' }));
  });

  it('is stopped by someone asking for changes, which lowers the level', async () => {
    await level('tacit');
    await step();

    const stopped = await step(open({ reviewDecision: 'CHANGES_REQUESTED' }));
    const after = await step(open({ headRefOid: 'sha2' }), new Date('2026-12-07T10:00:00Z'));

    expect([stopped, after]).toEqual(['stopped', 'none']);
    expect(await levelOf(db(), { repo: REPO, app: 'backoffice', scope: 'A1' })).toBe('shadow');
    expect(recordOwnApproval).not.toHaveBeenCalled();
  });

  it('waits for the internal review of its head, or for it to say it did not run (#1450)', async () => {
    await level('free');
    reviews.reviewed = { 41: 'sha0' };

    const reviewing = await step();
    reviews.failed = { 41: 'sha1' };
    const ended = await step();

    expect([reviewing, ended]).toEqual(['reviewing', 'approved']);
  });

  it('goes back to review with a bug its review could not fix, said once', async () => {
    await level('free');
    reviews.unfixed = { 41: 'sha1' };

    const result = await step();
    const again = await step();

    expect([result, again]).toEqual(['fallback', 'fallback']);
    expect(said()).toEqual([expect.stringContaining('Queda para revisión: queda un error o un riesgo importante sin corregir.')]);
    expect(recordOwnApproval).not.toHaveBeenCalled();
  });

  it('goes back to review with one still open from a head before, and not with a decision or a resolved one', async () => {
    // Arrange
    await level('free');
    const left = (kind: 'risk' | 'decision') =>
      saveFindings(db(), {
        repo: REPO,
        pr: 41,
        headSha: 'sha0',
        origin: 'run',
        findings: [{ path: 'src/a.ts', from: 1, to: 1, kind, title: kind, text: 'Algo.', severity: 'important' }],
        lineText: () => 'const a = 1;',
      });
    await left('decision');
    const risk = (await left('risk')).ids[0]!;

    // Act
    const withRisk = await step();
    await resolveFinding(db(), { repo: REPO, pr: 41, id: risk, by: 'ana-dev' });
    reviews.reviewed = { 41: 'sha2' };
    const withDecision = await step(open({ headRefOid: 'sha2' }));

    // Assert
    expect([withRisk, withDecision]).toEqual(['fallback', 'approved']);
  });

  it('in tacit, stops waiting if the review, asked for again, leaves a bug', async () => {
    await level('tacit');
    const waiting = await step();
    reviews.unfixed = { 41: 'sha1' };

    const later = await step(open(), new Date('2026-12-07T10:00:00Z'));

    expect([waiting, later]).toEqual(['window', 'fallback']);
    expect(recordOwnApproval).not.toHaveBeenCalled();
  });

  it('says which changes go on without a person: tacit and free, not one that was stopped', async () => {
    const before = [await goesOnAlone(null), await goesOnAlone(technical)];
    await level('free');
    const free = [await goesOnAlone(technical), await goesOnAlone({ ...technical, app: null }), await goesOnAlone({ ...technical, level: 'review' })];
    await step(open({ reviewDecision: 'CHANGES_REQUESTED' }));
    await level('free');

    expect(before).toEqual([false, false]);
    expect(free).toEqual([true, false, false]);
    expect([await goesOnAlone(technical), await goesOnAlone(technical, 41)]).toEqual([true, false]);
  });
});
