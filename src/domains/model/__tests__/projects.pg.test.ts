import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import type { IssuesIntegration } from '@platform/integrations/contract/issues.js';
import type { ExternalProject, ProjectChild, ProjectsRead } from '@platform/integrations/contract/projects.js';
import * as migration from '@platform/db/migrations/0112_model_projects.js';
import { listedProjects, projectById, projectsToRead, saveProject } from '../projects/store.js';
import { followProjects, searchProjects } from '../projects/sync.js';

// The trackers' projects (#954) against a real Postgres and a tracker that
// only knows one epic: found when one of its issues is a work of ronin's,
// read again on each tick, shown to whoever follows it, forgotten when the
// tracker no longer has it.
describe.skipIf(!TEST_DATABASE_URL)("the trackers' projects", () => {
  let db: Db;
  let drop: () => Promise<void>;
  let conn: string;
  let workspace: string;
  let tracker: FakeProjects;
  const REPO = 'northwind/shoppingcart';

  const child = (id: string, done = false): ProjectChild => ({
    ref: { connectionId: conn, kind: 'work', id },
    key: `SAN-${id}`,
    title: `Issue ${id}`,
    url: `https://tracker.example.com/SAN-${id}`,
    stateName: done ? 'Finalizada' : 'En curso',
    open: !done,
    done,
    changes: [],
  });

  class FakeProjects implements ProjectsRead {
    epic: ExternalProject | null = null;
    asked: string[] = [];
    async get(ref: ExternalRef): Promise<ExternalProject> {
      this.asked.push(`get ${ref.id}`);
      if (!this.epic || ref.id !== this.epic.ref.id) throw new IntegrationError('not_found', 'no está');
      return this.epic;
    }
    async search(): Promise<ExternalProject[]> {
      return this.epic ? [this.epic] : [];
    }
    async works(): Promise<never[]> {
      return [];
    }
    async blockers() {
      return [];
    }

    async of(work: ExternalRef): Promise<ExternalRef | null> {
      this.asked.push(`of ${work.id}`);
      return this.epic?.children.some((c) => c.ref.id === work.id) ? this.epic.ref : null;
    }
  }

  const resolve = async () => ({ projects: tracker }) as unknown as IssuesIntegration;

  const adopt = async (externalId: string): Promise<string> => {
    const project = await db.selectFrom('projects').select('id').where('repo', '=', REPO).executeTakeFirstOrThrow();
    const work = await db
      .insertInto('works')
      .values({
        workspace_id: workspace,
        project_id: project.id,
        key: `SAN-${externalId}`,
        title: 'Delegado',
        origin: 'assigned',
        state: 'ready',
        options: '{}',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('external_refs')
      .values({ entity_type: 'work', entity_id: work.id, connection_id: conn, kind: 'work', external_id: externalId, url: null })
      .execute();

    return work.id;
  };
  const projectOf = async (table: 'works' | 'tasks', id: string) =>
    (await db.selectFrom(table).select('tracker_project_id').where('id', '=', id).executeTakeFirstOrThrow()).tracker_project_id;

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of [
      'follows',
      'work_project_checks',
      'tracker_projects',
      'external_refs',
      'tasks',
      'works',
      'projects',
      'workspaces',
      'connections',
    ] as const)
      await db.deleteFrom(table).execute();
    conn = (
      await db
        .insertInto('connections')
        .values({ integration: 'jira', name: 'JIRA', roles: ['issues'], actor_profile: 'personal', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    workspace = (
      await db
        .insertInto('workspaces')
        .values({ slug: 'tienda', name: 'Tienda', issues_connection_id: conn, issues_scope: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db.insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).execute();
    tracker = new FakeProjects();
    tracker.epic = {
      ref: { connectionId: conn, kind: 'project', id: '100' },
      kind: 'epic',
      key: 'SAN-20',
      title: 'Checkout en un paso',
      body: 'Todo en una pantalla',
      stateName: 'En curso',
      open: true,
      url: 'https://tracker.example.com/SAN-20',
      children: [child('21', true), child('22')],
    };
  });

  it('brings the project of a delegated issue on the tick, and asks about that issue once a day', async () => {
    // Arrange
    await adopt('22');

    // Act
    await followProjects(db, resolve, REPO);
    await followProjects(db, resolve, REPO);

    // Assert
    const [listed] = await listedProjects(db, [REPO], 'ana');
    expect(listed).toMatchObject({ key: 'SAN-20', kind: 'epic', repo: REPO, followed: false });
    expect(listed!.children.map((c) => [c.key, c.done])).toEqual([
      ['SAN-21', true],
      ['SAN-22', false],
    ]);
    expect(tracker.asked.filter((a) => a.startsWith('of'))).toEqual(['of 22']);
  });

  it('reads it again on each tick, with what the tracker says now', async () => {
    // Arrange
    await adopt('22');
    await followProjects(db, resolve, REPO);
    tracker.epic = { ...tracker.epic!, children: [child('21', true), child('22', true), child('23')] };

    // Act
    await followProjects(db, resolve, REPO);

    // Assert
    const [listed] = await listedProjects(db, [REPO], 'ana');
    expect(listed!.children.map((c) => [c.key, c.done])).toEqual([
      ['SAN-21', true],
      ['SAN-22', true],
      ['SAN-23', false],
    ]);
  });

  it('shows one found by searching only to whoever follows it', async () => {
    // Arrange
    const [found] = await searchProjects(db, resolve, { workspaceId: workspace, connectionId: conn, repo: REPO, byRepo: false }, 'checkout', 3);
    await db
      .insertInto('follows')
      .values({ login: 'ana', item: `project:${found!.id}`, kind: 'project', repo: REPO, title: found!.title })
      .execute();

    // Act
    const ana = await listedProjects(db, [REPO], 'ana');
    const beto = await listedProjects(db, [REPO], 'beto');
    const toRead = await projectsToRead(db, REPO);

    // Assert
    expect(ana.map((p) => [p.key, p.followed])).toEqual([['SAN-20', true]]);
    expect(beto).toEqual([]);
    expect(toRead.map((p) => p.key)).toEqual(['SAN-20']);
  });

  it('forgets one its tracker no longer has', async () => {
    // Arrange
    await adopt('22');
    await followProjects(db, resolve, REPO);
    const [had] = await listedProjects(db, [REPO], 'ana');
    tracker.epic = null;

    // Act
    await followProjects(db, resolve, REPO);

    // Assert
    expect(await projectById(db, had!.id)).toBeNull();
  });

  it('keeps in the model the project of a work and of its parts (#1293)', async () => {
    // Arrange
    const work = await adopt('22');
    const { id: part } = await db
      .insertInto('tasks')
      .values({ work_id: work, position: 1, title: 'El total', state: 'pending', change_id: null })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('external_refs')
      .values({ entity_type: 'task', entity_id: part, connection_id: conn, kind: 'work', external_id: '21', url: null })
      .execute();

    // Act
    await followProjects(db, resolve, REPO);

    // Assert
    const [listed] = await listedProjects(db, [REPO], 'ana');
    expect(await projectOf('works', work)).toBe(listed!.id);
    expect(await projectOf('tasks', part)).toBe(listed!.id);
  });

  it("keeps a work's project when its children come without it, and takes it off once the tracker says it's in none", async () => {
    // Arrange
    const work = await adopt('22');
    await followProjects(db, resolve, REPO);
    const [listed] = await listedProjects(db, [REPO], 'ana');
    tracker.epic = { ...tracker.epic!, children: [child('21')] };

    // Act
    await followProjects(db, resolve, REPO);
    const cutShort = await projectOf('works', work);
    await db.deleteFrom('work_project_checks').execute();
    await followProjects(db, resolve, REPO);

    // Assert
    expect(cutShort).toBe(listed!.id);
    expect(await projectOf('works', work)).toBeNull();
  });

  it('leaves a work in its project when another one has its issue too, and moves it when only the other does', async () => {
    // Arrange
    const work = await adopt('22');
    const where = { workspaceId: workspace, repo: REPO };
    const epic = tracker.epic!;
    const milestone: ExternalProject = { ...epic, ref: { ...epic.ref, id: '200' }, kind: 'milestone', key: null, title: 'Diciembre' };
    const first = await saveProject(db, where, epic);

    // Act
    const other = await saveProject(db, where, milestone);
    const inBoth = await projectOf('works', work);
    await saveProject(db, where, { ...epic, children: [child('21')] });
    await saveProject(db, where, milestone);

    // Assert
    expect(inBoth).toBe(first.id);
    expect(await projectOf('works', work)).toBe(other.id);
  });

  it('the migration places what the projects already known say', async () => {
    // Arrange
    const work = await adopt('22');
    const loose = await adopt('99');
    const project = await saveProject(db, { workspaceId: workspace, repo: REPO }, tracker.epic!);

    // Act
    await migration.down(db as never);
    await migration.up(db as never);

    // Assert
    expect(await projectOf('works', work)).toBe(project.id);
    expect(await projectOf('works', loose)).toBeNull();
  });
});
