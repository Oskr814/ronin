import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import type { IssuesIntegration } from '@platform/integrations/contract/issues.js';
import type { ExternalProject, ProjectChild } from '@platform/integrations/contract/projects.js';
import { completeProjects } from '../projects/complete.js';
import { finishedIssues, listedProjects, projectById, projectsToRead, saveProject } from '../projects/store.js';
import { followProjects } from '../projects/sync.js';

// When a tracker's project is finished (#1352): out of the sidebar at once,
// back when it has something pending, and completed in its tracker only when
// ronin made it. Against a real Postgres and a tracker with one project.
describe.skipIf(!TEST_DATABASE_URL)('a finished project', () => {
  const REPO = 'northwind/shoppingcart';
  let db: Db;
  let drop: () => Promise<void>;
  let conn: string;
  let workspace: string;
  let project: ExternalProject;
  let completed: string[];
  let refuses: boolean;

  type State = 'open' | 'done' | 'canceled';
  const child = (id: string, state: State, change?: 'open' | 'draft' | 'merged'): ProjectChild => ({
    ref: { connectionId: conn, kind: 'work', id },
    key: `SAN-${id}`,
    title: `Issue ${id}`,
    url: `https://tracker.example.com/SAN-${id}`,
    stateName: state,
    open: state === 'open',
    done: state === 'done',
    changes: change ? [{ url: `https://github.com/${REPO}/pull/${id}`, number: Number(id), state: change, author: null }] : [],
  });

  const resolve = async () =>
    ({
      projects: { get: async () => project, of: async () => project.ref, search: async () => [project], works: async () => [] },
      completeProject: async (ref: ExternalRef) => {
        completed.push(ref.id);
        if (refuses) throw new IntegrationError('forbidden', 'sin permiso');
        project = { ...project, open: false, stateName: 'Completed' };
      },
    }) as unknown as IssuesIntegration;

  const tick = async (children?: ProjectChild[]) => {
    if (children) project = { ...project, children };
    await followProjects(db, resolve, REPO);
    await completeProjects(db, resolve, REPO);
  };
  const listed = async () => (await listedProjects(db, [REPO], 'ana')).map((p) => p.title);
  const stored = async () => (await projectById(db, String((await db.selectFrom('tracker_projects').select('id').executeTakeFirstOrThrow()).id)))!;
  const readLongAgo = () =>
    db
      .updateTable('tracker_projects')
      .set({ read_at: new Date(Date.now() - 2 * 3_600_000).toISOString() })
      .execute();

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  let work: string;
  let repoId: string;
  beforeEach(async () => {
    for (const table of [
      'runs',
      'follows',
      'work_project_checks',
      'tracker_projects',
      'external_refs',
      'tasks',
      'changes',
      'works',
      'projects',
      'workspaces',
      'connections',
    ] as const)
      await db.deleteFrom(table).execute();
    const connection = await db
      .insertInto('connections')
      .values({ integration: 'linear', name: 'Linear', roles: ['issues'], actor_profile: 'personal', config: '{}' })
      .returning('id')
      .executeTakeFirstOrThrow();
    conn = connection.id;
    const made = await db
      .insertInto('workspaces')
      .values({ slug: 'tienda', name: 'Tienda', issues_connection_id: conn, issues_scope: '{}' })
      .returning('id')
      .executeTakeFirstOrThrow();
    workspace = made.id;
    const repo = await db.insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).returning('id').executeTakeFirstOrThrow();
    repoId = repo.id;
    const delegated = await db
      .insertInto('works')
      .values({ workspace_id: workspace, project_id: repo.id, key: 'SAN-21', title: 'Delegado', origin: 'assigned', state: 'ready', options: '{}' })
      .returning('id')
      .executeTakeFirstOrThrow();
    work = delegated.id;
    await db
      .insertInto('external_refs')
      .values({ entity_type: 'work', entity_id: work, connection_id: conn, kind: 'work', external_id: '21', url: null })
      .execute();

    completed = [];
    refuses = false;
    project = {
      ref: { connectionId: conn, kind: 'project', id: '100' },
      kind: 'project',
      key: null,
      title: 'Checkout en un paso',
      body: '',
      stateName: 'In Progress',
      open: true,
      url: 'https://tracker.example.com/project/100',
      children: [child('21', 'open'), child('22', 'open')],
    };
  });

  it('leaves the sidebar with its last issue finished, though its tracker has it open, and canceled ones do not hold it', async () => {
    // Arrange
    await tick();
    const before = await listed();

    // Act
    await tick([child('21', 'done'), child('22', 'canceled')]);

    // Assert
    expect(before).toEqual(['Checkout en un paso']);
    expect(await listed()).toEqual([]);
    expect(await stored()).toMatchObject({ open: true });
  });

  it.each(['open', 'draft'] as const)('stays while one of its issues has a pull request (%s)', async (state) => {
    // Act
    await tick([child('21', 'done', state), child('22', 'done')]);

    // Assert
    expect(await listed()).toEqual(['Checkout en un paso']);
  });

  it('stays while a pull request of ronin is open, or a run is going, and leaves when it ends', async () => {
    // Arrange
    await tick();
    const change = await db
      .insertInto('changes')
      .values({ project_id: repoId, work_id: work, head_sha: null, branch: 'ronin/san-21', state: 'open' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await tick([child('21', 'done'), child('22', 'done')]);
    const withChange = await listed();
    await db.updateTable('changes').set({ state: 'merged' }).where('id', '=', change.id).execute();
    await db
      .insertInto('runs')
      .values({
        run_id: 'run-1',
        day: '2026-12-23',
        repo: REPO,
        task_type: 'implement',
        label: 'Implementar',
        work_id: work,
        account: 'default',
        worktree: '/tmp/taller',
        started_at: new Date().toISOString(),
      } as never)
      .execute();
    const withRun = await listed();

    // Act
    await db.updateTable('runs').set({ ended_at: new Date().toISOString() }).execute();

    // Assert
    expect(withChange).toEqual(['Checkout en un paso']);
    expect(withRun).toEqual(['Checkout en un paso']);
    expect(await listed()).toEqual([]);
  });

  it('stays when its tracker has more issues than the ones it gave', async () => {
    // Arrange
    project = { ...project, partial: true };

    // Act
    await tick([child('21', 'done')]);

    // Assert
    expect(await listed()).toEqual(['Checkout en un paso']);
  });

  it('goes on being read, and is back when an issue is added or reopened', async () => {
    // Arrange
    await tick([child('21', 'done'), child('22', 'done')]);
    const justRead = await projectsToRead(db, REPO);
    await readLongAgo();

    // Act
    await tick([child('21', 'done'), child('22', 'done'), child('23', 'open')]);

    // Assert
    expect(justRead).toEqual([]);
    expect(await listed()).toEqual(['Checkout en un paso']);
  });

  it('stays among what a person follows, as finished; one without issues yet is not', async () => {
    // Arrange
    const saved = await saveProject(db, { workspaceId: workspace, repo: REPO }, { ...project, children: [] });
    await db
      .insertInto('follows')
      .values({ login: 'ana', item: `project:${saved.id}`, kind: 'project', repo: REPO, title: saved.title })
      .execute();
    const [empty] = await listedProjects(db, [REPO], 'ana');

    // Act
    await tick([child('21', 'done'), child('22', 'done')]);

    // Assert
    const [followed] = await listedProjects(db, [REPO], 'ana');
    expect(empty).toMatchObject({ followed: true, finished: false });
    expect(followed).toMatchObject({ followed: true, finished: true });
    expect(await listedProjects(db, [REPO], 'beto')).toEqual([]);
  });

  it('says which issues are finished with it, and none while something is pending', async () => {
    // Arrange
    await tick([child('21', 'done'), child('22', 'open')]);
    const before = await finishedIssues(db, [REPO]);

    // Act
    await tick([child('21', 'done'), child('22', 'canceled')]);

    // Assert
    expect(before).toEqual([]);
    expect((await finishedIssues(db, [REPO])).sort((a, b) => a.key.localeCompare(b.key))).toEqual([
      { key: 'SAN-21', workspace: 'tienda' },
      { key: 'SAN-22', workspace: 'tienda' },
    ]);
  });

  it('is completed in its tracker once when ronin made it', async () => {
    // Arrange
    project = { ...project, madeByRonin: true };
    await tick();

    // Act
    await tick([child('21', 'done'), child('22', 'done')]);
    await tick();

    // Assert
    expect(completed).toEqual(['100']);
    expect(await stored()).toMatchObject({ completed: true, open: false, stateName: 'Completed' });
  });

  it("is never completed when it's a person's, nor when all of it was canceled", async () => {
    // Act
    await tick([child('21', 'done'), child('22', 'done')]);
    project = { ...project, madeByRonin: true };
    await readLongAgo();
    await tick([child('21', 'canceled'), child('22', 'canceled')]);

    // Assert
    expect(completed).toEqual([]);
    expect(await stored()).toMatchObject({ completed: false, open: true });
  });

  it('is completed in the model alone when its tracker refuses, without trying on every tick', async () => {
    // Arrange
    project = { ...project, madeByRonin: true };
    refuses = true;

    // Act
    await tick([child('21', 'done'), child('22', 'done')]);
    await tick();

    // Assert
    expect(completed).toEqual(['100']);
    expect(await stored()).toMatchObject({ completed: true, open: true });
    expect(await listed()).toEqual([]);
  });

  it('is open again in the model with an issue reopened, and completed again only when nothing is pending', async () => {
    // Arrange
    project = { ...project, madeByRonin: true };
    await tick([child('21', 'done'), child('22', 'done')]);
    await readLongAgo();

    // Act
    await tick([child('21', 'done'), child('22', 'open')]);
    const reopened = { project: await stored(), listed: await listed(), completed: [...completed] };
    project = { ...project, open: true };
    await tick([child('21', 'done'), child('22', 'done')]);

    // Assert
    expect(reopened.project.completed).toBe(false);
    expect(reopened.listed).toEqual(['Checkout en un paso']);
    expect(reopened.completed).toEqual(['100']);
    expect(completed).toEqual(['100', '100']);
    expect(await stored()).toMatchObject({ completed: true });
  });
});
