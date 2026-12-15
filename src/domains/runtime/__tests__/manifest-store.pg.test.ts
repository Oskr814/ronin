import { describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL } from '@platform/db/testing.js';
import { useTestDb } from '@platform/db/use-test-db.js';
import { withActiveRepo } from '@platform/agents/repo-context.js';

vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));

const { adoptRepoManifest, saveManifestVersion } = await import('../manifest-store.js');

// Where the manifest ronin keeps lives (#925): the repo's entry in its
// project, with its versions. Invented data.
const REPO = 'northwind/shoppingcart';
const text = (path: string) =>
  JSON.stringify({
    apps: {
      web: {
        path,
        steps: [{ start: 'npm run dev', name: 'web' }],
        baseUrl: 'http://127.0.0.1:3000',
        users: [{ role: 'admin', username: 'admin@example.com', password: 'seed' }],
        login: [{ goto: '/login' }],
      },
    },
  });

describe.runIf(TEST_DATABASE_URL)('saveManifestVersion', () => {
  const db = useTestDb(['projects']);
  const entry = async () =>
    (await db().selectFrom('projects').select('config').where('repo', '=', REPO).executeTakeFirstOrThrow()).config as Record<string, any>;
  const seed = async () => {
    const workspace =
      (await db().selectFrom('workspaces').select('id').where('slug', '=', 'tienda').executeTakeFirst()) ??
      (await db().insertInto('workspaces').values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow());
    await db()
      .insertInto('projects')
      .values({ workspace_id: workspace.id, repo: REPO, config: JSON.stringify({ productRepo: REPO, productRepoPath: '/sc', extra: 'se queda' }) })
      .execute();
  };

  it("takes the repository's in only while ronin keeps none, then keeps the agent's repairs as new versions", async () => {
    await seed();

    await adoptRepoManifest(REPO, text('web'), 'origin/main');
    await adoptRepoManifest(REPO, text('otra'), 'origin/main');
    await saveManifestVersion(REPO, { text: text('apps/web'), by: 'ronin', why: 'La app vive en apps/web' });
    const kept = await entry();

    expect(kept.extra).toBe('se queda');
    expect(kept.appManifest).toMatchObject({ text: text('apps/web'), by: 'ronin', why: 'La app vive en apps/web' });
    expect(kept.appManifest.history).toEqual([
      { text: text('web'), by: 'ronin', at: expect.any(String), why: 'Tomado del ronin.app.json del repositorio (origin/main)' },
    ]);
  });

  it("updates the active repo's entry, so the rest of the run reads it", async () => {
    await seed();

    const active = await withActiveRepo({ productRepo: REPO, productRepoPath: '/sc' }, async () => {
      await saveManifestVersion(REPO, { text: text('web'), by: 'ronin', why: 'Primera versión' });
      const { currentRepo } = await import('@platform/agents/repo-context.js');

      return currentRepo()?.appManifest?.text;
    });

    expect(active).toBe(text('web'));
  });
});
