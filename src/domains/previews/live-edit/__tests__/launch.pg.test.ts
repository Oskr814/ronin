import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';

// Whose a preview's chat is (#1084): who brought the preview up, and whoever
// brings it up again. Invented data.

const REPO = 'northwind/shoppingcart';
const launched: unknown[] = [];

vi.mock('@platform/workers/worker-launch.js', () => ({ launchWorker: (_name: string, request: unknown) => launched.push(request) }));

const { ensurePreviewChat, previewOwner, sweepPreviewChats } = await import('../launch.js');
const { openSessionOf } = await import('../store.js');

describe.skipIf(!TEST_DATABASE_URL)("whose a preview's chat is", () => {
  let db: Db;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });

  afterAll(async () => drop());

  beforeEach(async () => {
    launched.length = 0;
    await db.deleteFrom('live_sessions').execute();
  });

  it('is who brought the preview up', async () => {
    // Act
    const started = await ensurePreviewChat(db, REPO, 51, 'ana-dev');

    // Assert
    const session = (await openSessionOf(db, REPO, 51))!;
    expect(started).toBe(true);
    expect(launched).toHaveLength(1);
    expect(previewOwner(session)).toBe('ana-dev');
  });

  it('passes to who brings the preview up again, with the same chat', async () => {
    // Arrange
    await ensurePreviewChat(db, REPO, 51, 'ana-dev');
    const first = (await openSessionOf(db, REPO, 51))!;

    // Act
    const started = await ensurePreviewChat(db, REPO, 51, 'luis-qa');

    // Assert
    const session = (await openSessionOf(db, REPO, 51))!;
    expect(started).toBe(false);
    expect([session.id, previewOwner(session)]).toEqual([first.id, 'luis-qa']);
  });

  it('keeps it when the sweep finds the chat without saying who, and says nobody for a preview that never said', async () => {
    // Arrange
    await ensurePreviewChat(db, REPO, 51, 'ana-dev');

    // Act
    await sweepPreviewChats(db, REPO, [{ pr: 51 }, { pr: 52 }, { pr: 53, by: 'luis-qa' }]);

    // Assert
    const owners = await Promise.all([51, 52, 53].map(async (pr) => previewOwner((await openSessionOf(db, REPO, pr))!)));
    expect(owners).toEqual(['ana-dev', null, 'luis-qa']);
  });
});
