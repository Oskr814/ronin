import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { repoVocabularies } from './repo-vocabulary.js';

// Each repo's words (#611), by the integrations of its workspace.
describe.skipIf(!TEST_DATABASE_URL)('repoVocabularies', () => {
  let db: Db;
  let drop: () => Promise<void>;

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of ['projects', 'workspaces', 'connections'] as const) await db.deleteFrom(table).execute();
  });

  it("names a repo's changes by its code integration and its issues by its issues integration, and GitHub's for one it doesn't know", async () => {
    const connection = async (integration: string) =>
      (
        await db
          .insertInto('connections')
          .values({ integration, name: integration, roles: ['issues', 'code'], actor_profile: 'service_account', config: '{}' })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;
    const [gitlab, jira] = [await connection('gitlab'), await connection('jira')];
    const workspace = (
      await db
        .insertInto('workspaces')
        .values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}', issues_connection_id: jira, code_connection_id: gitlab })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db.insertInto('projects').values({ workspace_id: workspace, repo: 'contoso/contoso', config: '{}' }).execute();

    const words = await repoVocabularies(db, ['contoso/contoso', 'northwind/shoppingcart']);

    expect(words['contoso/contoso']).toMatchObject({ change: { one: 'merge request', prefix: '!' }, issue: { one: 'incidencia', article: 'la' } });
    expect(words['northwind/shoppingcart']).toMatchObject({ change: { one: 'pull request' }, issue: { one: 'issue' } });
  });
});
