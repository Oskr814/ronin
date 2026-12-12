import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { Db } from '@platform/db/db.js';
import type { ExternalProject } from '@platform/integrations/contract/projects.js';
import type { Access } from '@domains/access/types.js';

let db: Db | null = null;
vi.mock('@platform/db/db.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/db/db.js')>()),
  getDb: () => db,
}));
// The tracker answers with the epic as it is now.
const tracker = vi.hoisted(() => ({ epic: null as ExternalProject | null, reads: 0 }));
vi.mock('@platform/integrations/registry/registry.js', () => ({
  connectionRegistry: () => ({
    resolve: async () => ({
      projects: {
        get: async () => {
          tracker.reads += 1;
          return tracker.epic;
        },
      },
    }),
  }),
}));

const { projectsRoutes } = await import('../routes.js');
const { saveProject } = await import('@domains/model/projects/store.js');

const REPO = 'northwind/shoppingcart';
const SEES: Access = { admin: false, repos: [{ repo: REPO, role: 'todo' }] };
const call = (path: string, access = SEES) => projectsRoutes().request(path, undefined, { session: { login: 'ana', token: 't' }, access } as never);

// /api/projects/:n (#954), against a real Postgres: a project's page, with
// its issues as the dashboard opens them, read again when it's stale.
describe.skipIf(!TEST_DATABASE_URL)('the project routes', () => {
  let drop: () => Promise<void>;
  let conn: string;
  let workspace: string;

  beforeAll(async () => {
    let made: Db;
    ({ db: made, drop } = await testDb());
    db = made;
  });
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of ['follows', 'tracker_projects', 'external_refs', 'works', 'projects', 'workspaces', 'connections'] as const)
      await db!.deleteFrom(table).execute();
    conn = (
      await db!
        .insertInto('connections')
        .values({ integration: 'jira', name: 'JIRA', roles: ['issues'], actor_profile: 'personal', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    workspace = (
      await db!
        .insertInto('workspaces')
        .values({ slug: 'tienda', name: 'Tienda', issues_connection_id: conn, issues_scope: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    tracker.reads = 0;
    tracker.epic = {
      ref: { connectionId: conn, kind: 'project', id: '100' },
      kind: 'epic',
      key: 'SAN-20',
      title: 'Checkout en un paso',
      body: 'Todo en una pantalla',
      stateName: 'En curso',
      open: true,
      url: 'https://tracker.example.com/SAN-20',
      children: [
        {
          ref: { connectionId: conn, kind: 'work', id: '101' },
          key: 'SAN-21',
          title: 'Guardar la dirección',
          url: 'https://tracker.example.com/SAN-21',
          stateName: 'Finalizada',
          open: false,
          done: true,
          changes: [],
        },
      ],
    };
  });

  it('shows the page with its issues by their id in the dashboard, and its description', async () => {
    // Arrange
    const saved = await saveProject(db!, { workspaceId: workspace, repo: REPO }, tracker.epic!);

    // Act
    const res = await call(`/${saved.id}`);

    // Assert
    expect(res.status).toBe(200);
    const { project } = await res.json();
    expect(project).toMatchObject({ id: `project:${saved.id}`, tracker: 'jira', kind: 'epic', key: 'SAN-20', body: 'Todo en una pantalla', followed: false });
    expect(project.issues).toEqual([expect.objectContaining({ item: 'tienda/SAN-21', key: 'SAN-21', done: true, inRonin: false })]);
    expect(tracker.reads).toBe(0);
  });

  it('reads it again when the last read is older than a minute', async () => {
    // Arrange
    const saved = await saveProject(db!, { workspaceId: workspace, repo: REPO }, tracker.epic!);
    await db!
      .updateTable('tracker_projects')
      .set({ read_at: new Date(Date.now() - 120_000).toISOString() })
      .execute();
    tracker.epic = { ...tracker.epic!, title: 'Checkout en una pantalla' };

    // Act
    const { project } = await (await call(`/${saved.id}`)).json();

    // Assert
    expect(tracker.reads).toBe(1);
    expect(project.title).toBe('Checkout en una pantalla');
  });

  it("refuses one of a repo the person doesn't see", async () => {
    // Arrange
    const saved = await saveProject(db!, { workspaceId: workspace, repo: REPO }, tracker.epic!);

    // Act
    const res = await call(`/${saved.id}`, { admin: false, repos: [] });

    // Assert
    expect(res.status).toBe(404);
  });
});
