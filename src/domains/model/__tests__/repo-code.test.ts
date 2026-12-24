import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearBranchNames, setBranchNames } from '@platform/git/branch-names.js';
import { fakeRepo, type FakeRepo } from './fake-repo.js';

const REPO = 'northwind/shoppingcart';
const PERSON = { id: '7', login: 'ana' };

const state = vi.hoisted(() => ({ repo: null as unknown, modelOpen: [] as number[] }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => state.repo }));
vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart' }) }));
vi.mock('@platform/config/config.js', () => ({ config: { githubLogin: 'dev' } }));
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
vi.mock('../open-changes.js', () => ({ openChangeNumbers: async () => state.modelOpen }));

const code = await import('../repo-code.js');

let repo: FakeRepo;

beforeEach(() => {
  repo = fakeRepo(REPO);
  state.repo = repo;
  state.modelOpen = [];
  clearBranchNames();
});

const numberOf = (ref: { id: string }) => Number(ref.id.slice(ref.id.lastIndexOf('#') + 1));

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

  it("lists ronin's open ones out of what the model has open, by number", async () => {
    // Arrange
    const slice = await repo.open({ branch: 'ronin/5/slice-1' });
    const renamed = await repo.open({ branch: 'feat/APP-5-descuento' });
    await repo.open({ branch: 'feature/de-ana' });
    setBranchNames(REPO, { 'ronin/5/slice-2': 'feat/APP-5-descuento' });
    state.modelOpen = [numberOf(slice), numberOf(renamed)];

    // Act
    const open = await code.openRoninPrs();

    // Assert
    expect(open.map((pr) => pr.headRefName)).toEqual(['ronin/5/slice-1', 'feat/APP-5-descuento']);
  });

  it('leaves out one the model still has open that merged meanwhile, and one linked by hand on a branch of its own', async () => {
    // Arrange
    const merged = await repo.open({ branch: 'ronin/5/slice-1' });
    await repo.code.merge(merged, PERSON);
    const linked = await repo.open({ branch: 'fix/descuento-volumen' });
    const open = await repo.open({ branch: 'ronin/5/slice-2' });
    state.modelOpen = [numberOf(merged), numberOf(linked), numberOf(open)];

    // Act
    const listed = await code.openRoninPrs();

    // Assert
    expect(listed.map((pr) => pr.number)).toEqual([numberOf(open)]);
  });

  it("keeps the rest when one the model has open isn't in the repository anymore", async () => {
    // Arrange
    const open = await repo.open({ branch: 'ronin/5/slice-1' });
    state.modelOpen = [numberOf(open), 999];

    // Act
    const listed = await code.openRoninPrs();

    // Assert
    expect(listed.map((pr) => pr.number)).toEqual([numberOf(open)]);
  });

  it('asks the repository nothing when the model has none open', async () => {
    // Arrange
    await repo.open({ branch: 'ronin/5/slice-1' });
    const getChanges = vi.spyOn(repo.code, 'getChanges');

    // Act
    const listed = await code.openRoninPrs();

    // Assert
    expect(listed).toEqual([]);
    expect(getChanges).not.toHaveBeenCalled();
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

  it('reads the failed checks with their logs, one that did not run among them', async () => {
    // Arrange
    const ref = await repo.open({ branch: 'ronin/5/slice-1', number: 10 });
    repo.code.world.setCheck(ref, 'E2E', 'failure', undefined, undefined, '##[error]boom');
    repo.code.world.setCheck(ref, 'Lint', 'failure');

    // Act
    const failed = await code.failedChecksOf(10);

    // Assert
    expect(failed).toEqual([
      { name: 'E2E', log: '##[error]boom' },
      { name: 'Lint', log: '' },
    ]);
  });

  it('names the checks that fail with their link, only a web address, without its own statuses', async () => {
    // Arrange
    const ref = await repo.open({ branch: 'ronin/5/slice-1', number: 10 });
    repo.code.world.setCheck(ref, 'E2E', 'failure', 'https://ci.example.com/jobs/1');
    repo.code.world.setCheck(ref, 'Lint', 'failure', 'javascript:alert(1)');
    repo.code.world.setCheck(ref, 'Build', 'success', 'https://ci.example.com/jobs/2');
    repo.code.world.setCheck(ref, 'ronin/review', 'failure');

    // Act
    const failing = await code.failingChecksOf(10);

    // Assert
    expect(failing).toEqual([{ name: 'E2E', url: 'https://ci.example.com/jobs/1' }, { name: 'Lint' }]);
  });

  it('lists the files a pull request touches', async () => {
    // Arrange
    const ref = await repo.open({ branch: 'ronin/9/slice-1', files: { 'docs/total.md': '# Total' }, number: 9 });
    const opened = { number: Number(ref.id.split('#').pop()) };

    // Act
    const files = await code.prFileStatuses(opened.number);

    // Assert
    expect(files).toEqual([{ path: 'docs/total.md', added: true }]);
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
