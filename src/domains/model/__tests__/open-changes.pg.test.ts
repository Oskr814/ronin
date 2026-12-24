import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { ChangeState } from '@platform/db/schema.js';
import { openChangeNumbers, openChangeOfBranch } from '../open-changes.js';

// The changes the model has open, by repo, against a real Postgres: what
// the tick reads from GitHub by number instead of listing the repository.
describe.skipIf(!TEST_DATABASE_URL)('the open changes of the model', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let connection: string;
  const projects: Record<string, string> = {};
  const REPO = 'northwind/shoppingcart';
  const OTHER = 'contoso/contoso';

  const change = async (repo: string, number: number, state: ChangeState) => {
    const { id } = await db
      .insertInto('changes')
      .values({ project_id: projects[repo]!, branch: `ronin/${number}/slice-1`, state })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('external_refs')
      .values({ entity_type: 'change', entity_id: id, connection_id: connection, kind: 'change', external_id: `${repo}#${number}` })
      .execute();
  };

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of ['repo_changes', 'repo_reads', 'external_refs', 'changes', 'projects', 'workspaces', 'connections'] as const)
      await db.deleteFrom(table).execute();
    connection = (
      await db
        .insertInto('connections')
        .values({ integration: 'github', name: 'Código', roles: ['code', 'issues'], actor_profile: 'personal', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const workspace = (
      await db
        .insertInto('workspaces')
        .values({ slug: 'default', name: 'Tienda', issues_connection_id: connection, code_connection_id: connection, issues_scope: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    for (const repo of [REPO, OTHER])
      projects[repo] = (await db.insertInto('projects').values({ workspace_id: workspace, repo, config: '{}' }).returning('id').executeTakeFirstOrThrow()).id;
  });

  it("gives the repo's open ones, by number, without the merged, the closed or another repo's", async () => {
    // Arrange
    await change(REPO, 12, 'open');
    await change(REPO, 4, 'open');
    await change(REPO, 7, 'merged');
    await change(REPO, 8, 'closed');
    await change(OTHER, 30, 'open');

    // Act
    const numbers = await openChangeNumbers(REPO, db);

    // Assert
    expect(numbers).toEqual([4, 12]);
  });

  it('gives none when the repo has no open change', async () => {
    // Arrange
    await change(OTHER, 30, 'open');

    // Act
    const numbers = await openChangeNumbers(REPO, db);

    // Assert
    expect(numbers).toEqual([]);
  });

  const listed = (number: number, state: string, shown: Record<string, unknown> | null) =>
    db
      .insertInto('repo_changes')
      .values({ repo: REPO, number, position: number, state, title: 'Cupón', shown: shown && JSON.stringify(shown), closes: '[]' })
      .execute();

  it("gives a branch's open change from the model", async () => {
    // Arrange
    await change(REPO, 12, 'open');
    await change(REPO, 7, 'merged');
    await change(OTHER, 30, 'open');

    // Act
    const numbers = await Promise.all([12, 7, 30].map((n) => openChangeOfBranch(REPO, `ronin/${n}/slice-1`, db)));

    // Assert
    expect(numbers).toEqual([12, null, null]);
  });

  it("gives one that isn't ronin's from the repository's last read, never a fork's or a closed one", async () => {
    // Arrange
    await db.insertInto('repo_reads').values({ repo: REPO, read_at: new Date().toISOString() }).execute();
    await listed(20, 'open', { headRefName: 'cupones' });
    await listed(21, 'open', { headRefName: 'cupones', fork: true });
    await listed(22, 'open', { headRefName: 'del-fork', fork: true });
    await listed(23, 'closed', null);

    // Act
    const numbers = await Promise.all(['cupones', 'del-fork', 'otra'].map((b) => openChangeOfBranch(REPO, b, db)));

    // Assert
    expect(numbers).toEqual([20, null, null]);
  });
});
