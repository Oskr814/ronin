import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeRepo, type FakeRepo } from './fake-repo.js';

const REPO = 'northwind/shoppingcart';
const PERSON = { id: '7', login: 'ana' };

const state = vi.hoisted(() => ({ repo: null as unknown, exhausted: [] as string[] }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => state.repo }));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart' }) }));
vi.mock('@platform/config/config.js', () => ({ config: { githubLogin: 'dev' } }));
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
vi.mock('@platform/integrations/github/quota.js', () => ({ recordActionsExhausted: async (repo: string) => void state.exhausted.push(repo) }));

const code = await import('../repo-code.js');

let repo: FakeRepo;

beforeEach(() => {
  repo = fakeRepo(REPO);
  state.repo = repo;
  state.exhausted = [];
});

// The active repo's pull requests through its code integration (#970).
describe('the pull requests of the active repo', () => {
  it('reads one as the tick always did, leaving ronin/ statuses out of its checks', async () => {
    // Arrange
    repo.code.world.requireApprovals(repo.project, 'main', 1);
    const ref = await repo.open({ branch: 'ronin/5/slice-1', number: 12 });
    repo.code.world.setCheck(ref, 'ronin/review', 'success');
    repo.code.world.setCheck(ref, 'CI', 'pending');
    repo.code.world.approve(ref, PERSON);

    // Act
    const status = await code.readPrStatus(12);

    // Assert
    expect(status).toMatchObject({
      number: 12,
      state: 'OPEN',
      reviewDecision: 'APPROVED',
      checksPassing: false,
      checksPending: true,
      mergeable: true,
      headRefName: 'ronin/5/slice-1',
      baseRefName: 'main',
      isDraft: false,
    });
  });

  it("doesn't wait for checks in a repo without CI", async () => {
    // Arrange
    await repo.open({ branch: 'ronin/5/slice-1', number: 12 });
    repo.code.world.withoutCi(repo.project);

    // Act
    const status = await code.readPrStatus(12);

    // Assert
    expect(status).toMatchObject({ checksPassing: true, checksPending: false });
  });

  it("lists ronin's open ones, by their branch", async () => {
    // Arrange
    await repo.open({ branch: 'ronin/5/slice-1' });
    await repo.open({ branch: 'feature/de-ana' });

    // Act
    const open = await code.openRoninPrs();

    // Assert
    expect(open.map((pr) => pr.headRefName)).toEqual(['ronin/5/slice-1']);
  });

  it('moves what was stacked on a merged branch to its base', async () => {
    // Arrange
    await repo.open({ branch: 'ronin/5/slice-1', number: 10 });
    const above = await repo.open({ branch: 'ronin/5/slice-2', base: 'ronin/5/slice-1', number: 11 });

    // Act
    await code.retargetDependents('ronin/5/slice-1', 'main');

    // Assert
    expect((await repo.code.getChange(above)).base).toBe('main');
  });

  it("merges only what a person approved, or what was approved in ronin on its head, and then moves what's above", async () => {
    // Arrange
    const below = await repo.open({ branch: 'ronin/5/slice-1', number: 10 });
    const above = await repo.open({ branch: 'ronin/5/slice-2', base: 'ronin/5/slice-1', number: 11 });
    const head = (await repo.code.getChange(below)).headSha;

    // Act
    const refused = await code.mergeApprovedPr(10).catch((error: Error) => error.message);
    await code.mergeApprovedPr(10, { here: { sha: head, by: 'ana', at: '' } });

    // Assert
    expect(refused).toContain('no está aprobado');
    expect((await repo.code.getChange(below)).state).toBe('merged');
    expect((await repo.code.getChange(above)).base).toBe('main');
  });

  it('skips the base rules only when the repo asks for it on an approval given in ronin', async () => {
    // Arrange
    repo.code.world.requireApprovals(repo.project, 'main', 1);
    const ref = await repo.open({ branch: 'ronin/5/slice-1', number: 10 });
    const here = { sha: (await repo.code.getChange(ref)).headSha, by: 'ana', at: '' };

    // Act
    const blocked = await code.mergeApprovedPr(10, { here }).catch(() => 'bloqueado');
    await code.mergeApprovedPr(10, { here, admin: true });

    // Assert
    expect(blocked).toBe('bloqueado');
    expect((await repo.code.getChange(ref)).state).toBe('merged');
  });

  it("puts ronin's status on the head and says a comment once", async () => {
    // Arrange
    const ref = await repo.open({ branch: 'ronin/5/slice-1', number: 10 });

    // Act
    await code.setRoninStatus(10, 'pending', 'ronin está atendiendo lo que se pidió…');
    await code.commentOnPr(10, 'Mergeado.', 'auto-merged');
    await code.commentOnPr(10, 'Mergeado.', 'auto-merged');

    // Assert
    expect((await repo.code.getChange(ref)).checks).toEqual([{ name: 'ronin/review', state: 'pending' }]);
    expect(repo.code.world.comments(ref).map((c) => c.body)).toEqual(['Mergeado.']);
  });

  it('signs what it writes with an account that is also a person', async () => {
    // Arrange
    repo = fakeRepo(REPO, { actor: { profile: 'personal', identity: { id: '1', login: 'dev' } } });
    state.repo = repo;
    const ref = await repo.open({ branch: 'ronin/5/slice-1', number: 10 });

    // Act
    await code.commentOnPr(10, 'Listo.');

    // Assert
    expect(repo.code.world.comments(ref)[0]?.body).toBe('Listo.\n\n---\n🤖 ronin, a pedido de @dev');
  });

  it('reads the failed checks with their logs, and notes the minutes ran out', async () => {
    // Arrange
    const ref = await repo.open({ branch: 'ronin/5/slice-1', number: 10 });
    repo.code.world.setCheck(ref, 'E2E', 'failure', undefined, undefined, '##[error]boom');
    repo.code.world.outOfMinutes(ref, 'Lint');

    // Act
    const failed = await code.failedChecksOf(10);

    // Assert
    expect(failed).toEqual([
      { name: 'E2E', log: '##[error]boom' },
      { name: 'Lint', log: '', outOfMinutes: true },
    ]);
    expect(state.exhausted).toEqual([REPO]);
  });

  it('opens a pull request once per branch, a draft out of draft, and lists the files it touches', async () => {
    // Arrange
    repo.code.world.push(repo.project, 'ronin/9/spec', { 'docs/ronin/specs/total.md': '# Total' }, { from: 'main' });

    // Act
    const opened = await code.openPr({ branch: 'ronin/9/spec', base: 'main', title: 'Spec', body: 'El spec.', draft: true });
    const again = await code.openPr({ branch: 'ronin/9/spec', base: 'main', title: 'Spec', body: 'El spec.', draft: true });
    await code.markPrReady(opened.number);

    // Assert
    expect(again).toEqual(opened);
    expect((await repo.code.getChange(repo.change(opened.number))).draft).toBe(false);
    expect(await code.prFileStatuses(opened.number)).toEqual([{ path: 'docs/ronin/specs/total.md', added: true }]);
  });

  it("lists the open threads someone else opened, by their refs, leaving out ronin's and the resolved", async () => {
    // Arrange
    const ref = await repo.open({ branch: 'ronin/5/slice-1', files: { 'a.ts': 'uno\ndos' }, number: 10 });
    repo.code.world.comment(ref, 'Esto falla con cero.', PERSON, { path: 'a.ts', line: 1 });
    await repo.code.comment(ref, 'Hallazgo de ronin.', 'review:1', { path: 'a.ts', line: 2 });
    const resolved = repo.code.world.comment(ref, 'Ya está.', PERSON, { path: 'a.ts', line: 2 });
    const thread = (await repo.code.discussion(ref)).threads.find((t) => t.comments[0]?.ref.id === resolved.id)!;
    await repo.code.resolveThread(ref, thread.ref, true, null);

    // Act
    const open = await code.othersOpenThreads(10);

    // Assert
    const threads = (await repo.code.discussion(ref)).threads;
    expect(open).toEqual([expect.objectContaining({ id: threads[0]!.ref.id, body: 'Esto falla con cero.' })]);
  });
});
