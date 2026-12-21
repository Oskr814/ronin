import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import { createSession, updateSession } from '@domains/spec/store.js';
import { newSession, REPO } from '@domains/spec/__tests__/conversation-helpers.js';
import { specOf } from '../service/detail.js';

// The item's page knows its spec (#1086), going on or ended, to open on its
// draft. Invented data.

describe.skipIf(!TEST_DATABASE_URL)("an issue's spec on its page", () => {
  let db: Db;
  let drop: () => Promise<void>;

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });

  afterAll(async () => {
    await drop();
  });

  it('is the last one of the issue, also once it ended', async () => {
    // Arrange
    const asked = newSession({ issue: '501', issueNumber: 501, issueKey: `${REPO}#501`, item: `${REPO}#501`, branch: 'ronin/501/spec' });
    const session = await createSession(db, asked);
    await updateSession(db, session.id, { status: 'closed', outcome: 'merged' });

    // Act
    const spec = await specOf(db, REPO, { kind: 'issue', number: 501 });

    // Assert
    expect(spec).toEqual({ id: session.id, status: 'closed', outcome: 'merged', local: false });
  });

  it('is none for an issue without one, or a pull request', async () => {
    // Act
    const none = await Promise.all([specOf(db, REPO, { kind: 'issue', number: 502 }), specOf(db, REPO, { kind: 'pr', number: 212 })]);

    // Assert
    expect(none).toEqual([null, null]);
  });
});
