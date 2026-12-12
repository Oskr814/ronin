import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import type { IssuesIntegration } from '@platform/integrations/contract/issues.js';
import type { ExternalProject, ProjectChild, ProjectsRead } from '@platform/integrations/contract/projects.js';
import { listedProjects, projectById, projectsToRead } from '../projects/store.js';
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
    async of(work: ExternalRef): Promise<ExternalRef | null> {
      this.asked.push(`of ${work.id}`);
      return this.epic?.children.some((c) => c.ref.id === work.id) ? this.epic.ref : null;
    }
  }

  const resolve = async () => ({ projects: tracker }) as unknown as IssuesIntegration;

  const adopt = async (externalId: string) => {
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
  };

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of ['follows', 'work_project_checks', 'tracker_projects', 'external_refs', 'works', 'projects', 'workspaces', 'connections'] as const)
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
});
