import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';

vi.mock('@platform/workers/worker-launch.js', () => ({ launchWorker: vi.fn(() => 123) }));
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
vi.mock('@platform/agents/workshop.js', () => ({ wantedWorkshops: vi.fn(async () => []), setAsideClosed: vi.fn(async () => null) }));
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: vi.fn() }));

const { launchWorker } = await import('@platform/workers/worker-launch.js');
const { wantedWorkshops, setAsideClosed } = await import('@platform/agents/workshop.js');
const { codeOf } = await import('@platform/integrations/registry/code-of.js');
const {
  askAgreedChange,
  askChange,
  askChangeAction,
  broughtBack,
  claimNextAction,
  claimNextChange,
  closeChanges,
  closeKept,
  finishAction,
  finishChange,
  listChanges,
  ChangeRefused,
} = await import('../changes-store.js');
const { closeChangesOfClosed, keepWantedChanges } = await import('../launch.js');
const { askPrQuestion, somethingWaits } = await import('../store.js');

const AT = { repo: 'northwind/shoppingcart', pr: 12, headSha: 'aaa111', path: null, from: null, to: null, quote: '', request: 'El botón en naranja' };
const DONE = { status: 'done' as const, reply: 'Cambié el color.', subject: 'Botón naranja', commitSha: 'bbb222', files: ['app.css'], costUsd: 0.02 };

describe.skipIf(!TEST_DATABASE_URL)("the changes asked of a PR's companion", () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());
  beforeEach(async () => {
    await db.deleteFrom('pr_changes').execute();
    await db.deleteFrom('pr_change_actions').execute();
    await db.deleteFrom('pr_companions').execute();
    vi.mocked(launchWorker).mockClear();
  });

  it('makes them one at a time, and only for whoever has changes not sent', async () => {
    // Arrange
    const first = await askChange(db, AT, 'ana-dev');

    // Act
    const claimed = await claimNextChange(db, AT.repo, AT.pr);
    await finishChange(db, first.id, DONE);
    const other = await askChange(db, AT, 'luis-dev').catch((e: unknown) => e);
    const mine = await askChange(db, { ...AT, request: 'Y en negrita' }, 'ana-dev');
    const view = await listChanges(db, AT.repo, AT.pr);

    // Assert
    expect(claimed?.id).toBe(first.id);
    expect(other).toBeInstanceOf(ChangeRefused);
    expect(view.owner).toBe('ana-dev');
    expect(view.kept).toBeNull();
    expect(view.changes.map((c) => [c.id, c.status, c.commitSha])).toEqual([
      [first.id, 'done', 'bbb222'],
      [mine.id, 'pending', null],
    ]);
    expect(await somethingWaits(db, AT.repo, AT.pr)).toBe(true);
  });

  it("asks the change agreed to in a question's thread in its asker's name, once, and says why when it can't", async () => {
    // Arrange
    const q = await askPrQuestion(
      db,
      { repo: AT.repo, pr: AT.pr, headSha: 'aaa111', path: 'src/a.ts', from: 3, to: 4, quote: 'x', question: 'Hazlo' },
      'ana-dev',
    );
    const theirs = await askPrQuestion(
      db,
      { repo: AT.repo, pr: AT.pr, headSha: 'aaa111', path: 'src/b.ts', from: 1, to: 1, quote: 'y', question: 'Dale' },
      'luis-dev',
    );

    // Act
    const made = await askAgreedChange(db, q, 'Poner 6 en las dos listas');
    const again = await askAgreedChange(db, q, 'Poner 6 en las dos listas');
    const other = await askAgreedChange(db, theirs, 'Quitar el borde');

    // Assert
    const [change] = (await listChanges(db, AT.repo, AT.pr)).changes;
    expect(made).toBeNull();
    expect(change).toMatchObject({ askedBy: 'ana-dev', path: 'src/a.ts', from: 3, to: 4, request: 'Poner 6 en las dos listas', questionId: q.id });
    expect(again).toBe('ese cambio ya se pidió');
    expect(other).toMatch(/^ana-dev tiene cambios sin enviar/);
  });

  it('takes actions only from their owner, and frees the PR once they are sent', async () => {
    // Arrange
    const asked = await askChange(db, AT, 'ana-dev');
    await finishChange(db, asked.id, DONE);

    // Act
    const stranger = await askChangeAction(db, AT.repo, AT.pr, 'discard', 'luis-dev').catch((e: unknown) => e);
    const noMessage = await askChangeAction(db, AT.repo, AT.pr, 'send', 'ana-dev', { how: { squash: ' ' } }).catch((e: unknown) => e);
    const notASha = await askChangeAction(db, AT.repo, AT.pr, 'send', 'ana-dev', { how: { into: 'main; rm -rf' } }).catch((e: unknown) => e);
    await askChangeAction(db, AT.repo, AT.pr, 'send', 'ana-dev', { how: { squash: 'Botón naranja' } });
    const action = await claimNextAction(db, AT.repo, AT.pr);
    await closeChanges(db, AT.repo, AT.pr, 'sent');
    const after = await listChanges(db, AT.repo, AT.pr);
    const luis = await askChange(db, AT, 'luis-dev');

    // Assert
    expect(stranger).toBeInstanceOf(ChangeRefused);
    expect(noMessage).toBeInstanceOf(ChangeRefused);
    expect(notASha).toBeInstanceOf(ChangeRefused);
    expect(action).toMatchObject({ action: 'send', message: 'Botón naranja', squash: true, intoSha: null, askedBy: 'ana-dev' });
    expect(after.changes[0]?.status).toBe('sent');
    expect(luis.askedBy).toBe('luis-dev');
  });

  it('sends into a commit of the PR, or one per change', async () => {
    // Arrange
    const asked = await askChange(db, AT, 'ana-dev');
    await finishChange(db, asked.id, DONE);

    // Act
    await askChangeAction(db, AT.repo, AT.pr, 'send', 'ana-dev', { how: { into: 'abc1234' } });
    const into = await claimNextAction(db, AT.repo, AT.pr);
    await askChangeAction(db, AT.repo, AT.pr, 'send', 'ana-dev', { how: { each: true } });
    const each = await claimNextAction(db, AT.repo, AT.pr);

    // Assert
    expect(into).toMatchObject({ action: 'send', intoSha: 'abc1234', message: null });
    expect(each).toMatchObject({ action: 'send', intoSha: null, squash: false });
  });

  it('keeps apart only the changes of a workshop a run of ronin waits for, once', async () => {
    // Arrange
    const asked = await askChange(db, AT, 'ana-dev');
    await finishChange(db, asked.id, DONE);
    const other = await askChange(db, { ...AT, pr: 13 }, 'ana-dev');
    await finishChange(db, other.id, DONE);
    vi.mocked(wantedWorkshops).mockResolvedValue([{ pr: 12, by: 'fix-findings ronin/12/slice-1' }]);

    // Act
    const kept = await keepWantedChanges(db, AT.repo);
    const again = await keepWantedChanges(db, AT.repo);

    // Assert
    expect(kept).toEqual([12]);
    expect(again).toEqual([]);
    expect(await claimNextAction(db, AT.repo, 12)).toMatchObject({ action: 'keep', askedBy: 'ronin', message: 'fix-findings ronin/12/slice-1' });
    expect(await claimNextAction(db, AT.repo, 13)).toBeNull();
    expect(launchWorker).toHaveBeenCalledWith('domains/review/companion/worker', { repo: AT.repo, pr: 12 });
  });

  it('shows the kept ones with their branch until their owner brings them back', async () => {
    // Arrange
    const asked = await askChange(db, AT, 'ana-dev');
    await finishChange(db, asked.id, DONE);
    await askChangeAction(db, AT.repo, AT.pr, 'keep', 'ronin', { why: 'fix-findings' });
    const keep = (await claimNextAction(db, AT.repo, AT.pr))!;
    await closeChanges(db, AT.repo, AT.pr, 'kept', 'pasó a la rama x-vivo');
    await finishAction(db, AT.repo, AT.pr, keep.id, { result: 'feature-vivo' });

    // Act
    const view = await listChanges(db, AT.repo, AT.pr);
    const newOne = await askChange(db, { ...AT, request: 'Otro' }, 'ana-dev').catch((e: unknown) => e);
    const stranger = await askChangeAction(db, AT.repo, AT.pr, 'bring', 'luis-dev').catch((e: unknown) => e);
    await askChangeAction(db, AT.repo, AT.pr, 'bring', 'ana-dev');
    await broughtBack(db, AT.repo, AT.pr, new Map([[asked.id, 'ccc333']]));
    const after = await listChanges(db, AT.repo, AT.pr);

    // Assert
    expect(view.kept).toEqual({ branch: 'feature-vivo', why: 'fix-findings' });
    expect(newOne).toBeInstanceOf(ChangeRefused);
    expect(stranger).toBeInstanceOf(ChangeRefused);
    expect(after.kept).toBeNull();
    expect(after.changes.map((c) => [c.status, c.commitSha])).toEqual([['done', 'ccc333']]);
  });

  it('asks the kept ones again as new changes on the head', async () => {
    // Arrange
    const asked = await askChange(db, { ...AT, path: 'app.css', from: 3, to: 4 }, 'ana-dev');
    await finishChange(db, asked.id, DONE);
    await closeChanges(db, AT.repo, AT.pr, 'kept');

    // Act
    await closeKept(db, AT.repo, AT.pr, { headSha: 'fff999' });
    const view = await listChanges(db, AT.repo, AT.pr);

    // Assert
    expect(view.changes.map((c) => [c.status, c.headSha, c.path, c.request])).toEqual([
      ['discarded', 'aaa111', 'app.css', AT.request],
      ['pending', 'fff999', 'app.css', AT.request],
    ]);
  });

  it('closes what was left on a PR that closed, on its branch apart', async () => {
    // Arrange
    const asked = await askChange(db, AT, 'ana-dev');
    await finishChange(db, asked.id, DONE);
    const open = await askChange(db, { ...AT, pr: 13 }, 'ana-dev');
    await finishChange(db, open.id, DONE);
    const getChange = vi.fn(async (n: number) => ({ state: n === 12 ? 'closed' : 'open' }));
    vi.mocked(codeOf).mockResolvedValue({ code: { getChange }, change: (n: number) => n } as never);
    vi.mocked(setAsideClosed).mockResolvedValue('feature-vivo');

    // Act
    const closed = await closeChangesOfClosed(db, AT.repo);
    const view = await listChanges(db, AT.repo, 12);

    // Assert
    expect(closed).toEqual([12]);
    expect(setAsideClosed).toHaveBeenCalledWith(12);
    expect(view.changes[0]).toMatchObject({ status: 'discarded', error: 'el pull request se cerró: quedaron en la rama feature-vivo' });
    expect((await listChanges(db, AT.repo, 13)).changes[0]?.status).toBe('done');
  });

  it('leaves them as they are when they cannot go to their branch, for the next tick', async () => {
    // Arrange
    const asked = await askChange(db, AT, 'ana-dev');
    await finishChange(db, asked.id, DONE);
    vi.mocked(codeOf).mockResolvedValue({ code: { getChange: async () => ({ state: 'closed' }) }, change: (n: number) => n } as never);
    vi.mocked(setAsideClosed).mockRejectedValueOnce(new Error('push refused'));

    // Act
    const closed = await closeChangesOfClosed(db, AT.repo);
    const view = await listChanges(db, AT.repo, 12);

    // Assert
    expect(closed).toEqual([]);
    expect(view.changes[0]?.status).toBe('done');
  });
});
