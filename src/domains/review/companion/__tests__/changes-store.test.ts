import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'kysely';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';

vi.mock('@platform/workers/worker-launch.js', () => ({ launchWorker: vi.fn(() => 123) }));
vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));

const { launchWorker } = await import('@platform/workers/worker-launch.js');
const { askChange, askChangeAction, claimNextAction, claimNextChange, closeChanges, finishChange, listChanges, ChangeRefused } =
  await import('../changes-store.js');
const { keepIdleChanges } = await import('../launch.js');
const { somethingWaits } = await import('../store.js');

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
    expect(view.keepsAt).not.toBeNull();
    expect(view.changes.map((c) => [c.id, c.status, c.commitSha])).toEqual([
      [first.id, 'done', 'bbb222'],
      [mine.id, 'pending', null],
    ]);
    expect(await somethingWaits(db, AT.repo, AT.pr)).toBe(true);
  });

  it('takes actions only from their owner, and frees the PR once they are sent', async () => {
    // Arrange
    const asked = await askChange(db, AT, 'ana-dev');
    await finishChange(db, asked.id, DONE);

    // Act
    const stranger = await askChangeAction(db, AT.repo, AT.pr, 'discard', 'luis-dev').catch((e: unknown) => e);
    const noMessage = await askChangeAction(db, AT.repo, AT.pr, 'send', 'ana-dev', { message: ' ' }).catch((e: unknown) => e);
    await askChangeAction(db, AT.repo, AT.pr, 'send', 'ana-dev', { message: 'Botón naranja', squash: true });
    const action = await claimNextAction(db, AT.repo, AT.pr);
    await closeChanges(db, AT.repo, AT.pr, 'sent');
    const after = await listChanges(db, AT.repo, AT.pr);
    const luis = await askChange(db, AT, 'luis-dev');

    // Assert
    expect(stranger).toBeInstanceOf(ChangeRefused);
    expect(noMessage).toBeInstanceOf(ChangeRefused);
    expect(action).toMatchObject({ action: 'send', message: 'Botón naranja', squash: true, askedBy: 'ana-dev' });
    expect(after.changes[0]?.status).toBe('sent');
    expect(after.keepsAt).toBeNull();
    expect(luis.askedBy).toBe('luis-dev');
  });

  it('keeps apart the changes nobody touched for an hour, once', async () => {
    // Arrange
    const asked = await askChange(db, AT, 'ana-dev');
    await finishChange(db, asked.id, DONE);
    const fresh = await askChange(db, { ...AT, pr: 13 }, 'ana-dev');
    await finishChange(db, fresh.id, DONE);
    await sql`update pr_companions set changes_at = now() - interval '61 minutes' where pr = 12`.execute(db);

    // Act
    const kept = await keepIdleChanges(db, AT.repo);
    const again = await keepIdleChanges(db, AT.repo);

    // Assert
    expect(kept).toEqual([12]);
    expect(again).toEqual([]);
    expect(await claimNextAction(db, AT.repo, 12)).toMatchObject({ action: 'keep', askedBy: 'ronin' });
    expect(launchWorker).toHaveBeenCalledWith('domains/review/companion/worker', { repo: AT.repo, pr: 12 });
  });
});
