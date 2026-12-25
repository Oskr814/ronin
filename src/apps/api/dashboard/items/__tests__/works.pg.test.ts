import { markStagedPresentation, markStagedReview, stageChange, stageCommit, stagedOf } from '@domains/model/staged.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { WorkState } from '@platform/db/schema.js';
import { closedSlice, closedWork, modelWorks, workOfChange } from '../works.js';

// ronin's works for the dashboard (#501, B5), against a real Postgres: the
// sidebar lists what the model has, not what the tracker's labels say.
describe.skipIf(!TEST_DATABASE_URL)('modelWorks', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let github: string;
  let linear: string;
  let workspace: string;
  let project: string;
  const REPO = 'contoso/contoso';

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of ['blocks', 'events', 'external_refs', 'tasks', 'changes', 'works', 'projects', 'workspaces', 'connections'] as const) {
      await db.deleteFrom(table).execute();
    }
    const connection = async (integration: string, roles: Array<'issues' | 'code'>) =>
      (
        await db
          .insertInto('connections')
          .values({ integration, name: integration, roles, actor_profile: 'service_account', config: '{}' })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;
    github = await connection('github', ['issues', 'code']);
    linear = await connection('linear', ['issues']);
    workspace = (
      await db
        .insertInto('workspaces')
        .values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}', issues_connection_id: github, code_connection_id: github })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    project = (await db.insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).returning('id').executeTakeFirstOrThrow()).id;
  });

  async function addWork(key: string, state: WorkState, opts: { connection?: string; url?: string; title?: string } = {}): Promise<string> {
    const { id } = await db
      .insertInto('works')
      .values({ workspace_id: workspace, project_id: project, key, title: opts.title ?? key, origin: 'assigned', state, options: '{}' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('external_refs')
      .values({ entity_type: 'work', entity_id: id, connection_id: opts.connection ?? github, kind: 'work', external_id: key, url: opts.url ?? null })
      .execute();
    return id;
  }

  async function addTask(work: string, position: number, state: 'pending' | 'in_review' | 'merged', pr?: string): Promise<void> {
    let changeId: string | null = null;
    if (pr) {
      changeId = (
        await db
          .insertInto('changes')
          .values({ project_id: project, work_id: work, branch: `ronin/x/slice-${position}`, state: state === 'merged' ? 'merged' : 'open' })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;
      await db
        .insertInto('external_refs')
        .values({ entity_type: 'change', entity_id: changeId, connection_id: github, kind: 'change', external_id: pr })
        .execute();
    }
    await db
      .insertInto('tasks')
      .values({ work_id: work, position, title: `Tarea ${position}`, state, change_id: changeId })
      .execute();
  }

  it('lists the open works with their state, their tasks and the PR of each, as the slices the sidebar shows', async () => {
    const work = await addWork(`${REPO}#12`, 'in_progress', { url: 'https://github.com/contoso/contoso/issues/12', title: 'El total' });
    await addTask(work, 1, 'merged', `${REPO}#20`);
    await addTask(work, 2, 'in_review', `${REPO}#21`);
    await addTask(work, 3, 'pending');

    const works = await modelWorks(db, REPO);

    expect(works).toEqual([
      {
        id: `${REPO}#12`,
        key: `${REPO}#12`,
        workId: work,
        number: 12,
        title: 'El total',
        url: 'https://github.com/contoso/contoso/issues/12',
        status: 'in-progress',
        tracker: { connectionId: github, kind: 'work', id: `${REPO}#12`, url: 'https://github.com/contoso/contoso/issues/12' },
        slices: [
          { index: 0, title: 'Tarea 1', checked: true, prNumber: 20, change: { state: 'merged', draft: false } },
          { index: 1, title: 'Tarea 2', checked: false, prNumber: 21, change: { state: 'open', draft: false } },
          { index: 2, title: 'Tarea 3', checked: false, prNumber: null },
        ],
      },
    ]);
  });

  it('shows one taken up again by its fix of now, and the pull request of the one before apart (#1423)', async () => {
    // Arrange
    const work = await addWork(`${REPO}#12`, 'in_progress');
    await addTask(work, 1, 'merged', `${REPO}#20`);
    await addTask(work, 2, 'in_review', `${REPO}#21`);
    await db
      .updateTable('works')
      .set({ options: JSON.stringify({ fixAt: 2 }) })
      .execute();

    // Act
    const [shown] = await modelWorks(db, REPO);

    // Assert
    expect(shown!.slices.map((s) => s.prNumber)).toEqual([21]);
    expect(shown).toMatchObject({ past: [20] });
    expect(shown).not.toHaveProperty('prs');
  });

  it('tells why its issue is unassigned in its tracker, and nothing once it is assigned (#1371)', async () => {
    // Arrange
    await db.updateTable('workspaces').set({ issues_connection_id: linear }).execute();
    const work = await addWork('ENG-12', 'ready', { connection: linear });
    const { id: ana } = await db.insertInto('users').values({ name: 'Ana', login: 'ana-1371' }).returning('id').executeTakeFirstOrThrow();
    const view = async (assignment: object) => {
      await db
        .updateTable('works')
        .set({ responsible_user_id: ana, options: JSON.stringify({ assignment }) })
        .where('id', '=', work)
        .execute();

      return (await modelWorks(db, REPO))[0]!.unassigned;
    };

    // Act
    const unknown = await view({ state: 'unknown' });
    const rejected = await view({ state: 'rejected', who: { id: 'u1', login: 'Ana R.' } });
    const placed = await view({ state: 'placed', who: { id: 'u1', login: 'Ana R.' } });

    // Assert
    const responsible = { login: 'ana-1371', name: 'Ana' };
    expect(unknown).toEqual({ tracker: 'Linear', reason: 'unknown', responsible });
    expect(rejected).toEqual({ tracker: 'Linear', reason: 'rejected', responsible, who: 'Ana R.' });
    expect(placed).toBeUndefined();
  });

  it('tells a slice done and kept for ronin to review, from one reviewed and ready to go out (#1220)', async () => {
    // Arrange
    const work = await addWork(`${REPO}#13`, 'in_progress');
    await addTask(work, 1, 'pending');
    await addTask(work, 2, 'pending');
    await addTask(work, 3, 'pending');
    await stageCommit(db, REPO, 13, 0, { sha: 'a1', branch: 'ronin/13/slice-1', base: 'main', lease: null, closes: false });
    await stageChange(db, REPO, 13, 0, { title: 'Parte 1', body: '' });
    await stageCommit(db, REPO, 13, 1, { sha: 'b2', branch: 'ronin/13/slice-2', base: 'main', lease: null, closes: false });
    await stageChange(db, REPO, 13, 1, { title: 'Parte 2', body: '' });
    const second = (await stagedOf(db, work))[1]!.taskId;
    await markStagedReview(db, second, { sha: 'b2', failed: false, note: 'Sin hallazgos para atender' });
    await markStagedPresentation(db, second, { data: {} });

    // Act
    const [listed] = await modelWorks(db, REPO);

    // Assert
    expect(listed!.slices.map((s) => s.staged ?? null)).toEqual(['review', 'publish', null]);
  });

  it('leaves out the done and the discarded, and tells waiting from in progress', async () => {
    await addWork(`${REPO}#1`, 'done');
    await addWork(`${REPO}#2`, 'discarded');
    await addWork(`${REPO}#3`, 'ready');
    await addWork(`${REPO}#4`, 'in_review');

    const works = await modelWorks(db, REPO);

    expect(works.map((w) => [w.number, w.status])).toEqual(
      expect.arrayContaining([
        [3, 'other'],
        [4, 'in-progress'],
      ]),
    );
    expect(works).toHaveLength(2);
  });

  it('shows as blocked only what a person has to act on, as the tracker does', async () => {
    const labeled = await addWork(`${REPO}#5`, 'in_progress');
    const quota = await addWork(`${REPO}#6`, 'in_progress');
    const solved = await addWork(`${REPO}#7`, 'in_progress');
    await db
      .insertInto('blocks')
      .values([
        { entity_type: 'work', entity_id: labeled, reason: 'labeled', unblock: '{}' },
        { entity_type: 'work', entity_id: quota, reason: 'quota_exhausted', unblock: '{}' },
        { entity_type: 'work', entity_id: solved, reason: 'labeled', unblock: '{}', resolved_at: new Date() },
      ])
      .execute();

    const works = await modelWorks(db, REPO);

    expect(Object.fromEntries(works.map((w) => [w.number, w.status]))).toEqual({ 5: 'blocked', 6: 'in-progress', 7: 'in-progress' });
  });

  it('carries the sentence of its open block, not of a solved one, for a dashboard with no email', async () => {
    const work = await addWork(`${REPO}#8`, 'in_progress');
    await db
      .insertInto('blocks')
      .values([
        { entity_type: 'work', entity_id: work, reason: 'labeled', detail: 'el de antes', unblock: '{}', resolved_at: new Date('2026-12-01T00:00:00Z') },
        { entity_type: 'work', entity_id: work, reason: 'labeled', detail: 'Excepción no manejada', unblock: '{}', created_at: '2026-12-02T00:00:00Z' },
      ])
      .execute();

    const [view] = await modelWorks(db, REPO);

    expect(view).toMatchObject({ status: 'blocked', block: { reason: 'Excepción no manejada', at: '2026-12-02T00:00:00.000Z' } });
  });

  it("names a work of another tracker by its workspace and key, with no issue number and its tracker's link", async () => {
    await db.updateTable('workspaces').set({ issues_connection_id: linear }).where('id', '=', workspace).execute();
    const work = await addWork('ENG-12', 'in_progress', { connection: linear, url: 'https://linear.app/northwind/issue/ENG-12' });
    // The same work, as GitHub's import once read it: not its tracker anymore.
    await db
      .insertInto('external_refs')
      .values({ entity_type: 'work', entity_id: work, connection_id: github, kind: 'work', external_id: `${REPO}#30`, url: 'https://github.com/x' })
      .execute();

    const [found] = await modelWorks(db, REPO);

    expect(found).toMatchObject({
      id: 'tienda/ENG-12',
      key: 'ENG-12',
      url: 'https://linear.app/northwind/issue/ENG-12',
      tracker: { connectionId: linear, kind: 'work', id: 'ENG-12' },
    });
    expect(found.number).toBeUndefined();
  });

  it('gives each slice planned with its detail what it needs and its issue in the tracker, by the id its page opens with (#1002)', async () => {
    await db.updateTable('workspaces').set({ issues_connection_id: linear }).where('id', '=', workspace).execute();
    const work = await addWork('ENG-40', 'in_progress', { connection: linear });
    const [first, second] = await db
      .insertInto('tasks')
      .values([
        { work_id: work, position: 1, title: 'La tabla', state: 'merged', body: 'Lo que hace', depends_on: '[]' },
        { work_id: work, position: 2, title: 'La pantalla', state: 'pending', body: 'Lo otro', depends_on: '[1]', covers: '["R2"]' },
      ])
      .returning('id')
      .execute();
    await db
      .insertInto('external_refs')
      .values({
        entity_type: 'task',
        entity_id: second!.id,
        connection_id: linear,
        kind: 'work',
        external_id: 'uuid-42',
        url: 'https://linear.app/northwind/issue/ENG-42',
        key: 'ENG-42',
      })
      .execute();

    const [found] = await modelWorks(db, REPO);

    expect(first).toBeDefined();
    expect(found!.slices).toEqual([
      { index: 0, title: 'La tabla', checked: true, prNumber: null, dependsOn: [] },
      {
        index: 1,
        title: 'La pantalla',
        checked: false,
        prNumber: null,
        dependsOn: [0],
        covers: ['R2'],
        issue: {
          id: 'tienda/ENG-42',
          key: 'ENG-42',
          url: 'https://linear.app/northwind/issue/ENG-42',
          tracker: { connectionId: linear, kind: 'work', id: 'uuid-42', url: 'https://linear.app/northwind/issue/ENG-42' },
        },
      },
    ]);
  });

  it("gives a work its PRs outside its slices, open or merged, its spec's, so its page opens on it (#772)", async () => {
    await db.updateTable('workspaces').set({ issues_connection_id: linear }).where('id', '=', workspace).execute();
    const work = await addWork('ENG-15', 'new', { connection: linear });
    const change = async (pr: string, state: 'open' | 'merged' | 'closed') => {
      const { id } = await db
        .insertInto('changes')
        .values({ project_id: project, work_id: work, branch: 'ronin/eng-15/spec', state })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db.insertInto('external_refs').values({ entity_type: 'change', entity_id: id, connection_id: github, kind: 'change', external_id: pr }).execute();
    };
    await change(`${REPO}#49`, 'merged');
    await change(`${REPO}#50`, 'closed');
    await change(`${REPO}#51`, 'open');
    await addTask(work, 1, 'in_review', `${REPO}#52`);

    const [found] = await modelWorks(db, REPO);

    expect(found.prs).toEqual([51, 49]);
    expect(found.slices.map((s) => s.prNumber)).toEqual([52]);
  });

  it('gives a work the PRs linked by hand, open or merged and then closed, with the one that replaced each (#956)', async () => {
    await db.updateTable('workspaces').set({ issues_connection_id: linear }).where('id', '=', workspace).execute();
    const work = await addWork('ENG-16', 'new', { connection: linear });
    const change = async (pr: number, state: 'open' | 'merged' | 'closed') => {
      const { id } = await db
        .insertInto('changes')
        .values({ project_id: project, work_id: work, branch: `fix/${pr}`, state, linked_by: 'persona' })
        .returning('id')
        .executeTakeFirstOrThrow();
      const url = `https://github.com/${REPO}/pull/${pr}`;
      await db
        .insertInto('external_refs')
        .values({ entity_type: 'change', entity_id: id, connection_id: github, kind: 'change', external_id: `${REPO}#${pr}`, url })
        .execute();
      return id;
    };
    await change(60, 'merged');
    const replaced = await change(61, 'closed');
    await change(62, 'open');
    await db
      .insertInto('events')
      .values({
        source: 'dashboard',
        entity_type: 'change',
        entity_id: replaced,
        kind: 'change.replaced',
        payload: JSON.stringify({ pr: 61, replacement: 62 }),
      })
      .execute();

    const [found] = await modelWorks(db, REPO);

    expect(found.linked?.map((p) => [p.number, p.state, p.replacedBy])).toEqual([
      [62, 'open', undefined],
      [60, 'merged', undefined],
      [61, 'closed', 62],
    ]);
    expect(found.linked?.[0].url).toBe(`https://github.com/${REPO}/pull/62`);
  });

  it("names only its own repo's issues by number", async () => {
    await addWork('northwind/tracker#9', 'ready');

    const [found] = await modelWorks(db, REPO);

    expect(found).toMatchObject({ id: 'northwind/tracker#9', key: 'northwind/tracker#9' });
    expect(found.number).toBeUndefined();
  });

  it("lists nothing of another repo's project", async () => {
    await addWork(`${REPO}#12`, 'in_progress');

    expect(await modelWorks(db, 'northwind/shoppingcart')).toEqual([]);
  });

  it('finds a done work of another tracker by its dashboard id, with its last PR, so a link to it still opens', async () => {
    const work = await addWork('ENG-7', 'done', { connection: linear, url: 'https://linear.app/x/issue/ENG-7' });
    await addTask(work, 1, 'merged', `${REPO}#30`);
    await addTask(work, 2, 'merged', `${REPO}#31`);

    const found = await closedWork(db, 'tienda/ENG-7', [REPO]);

    expect(found).toEqual({
      repo: REPO,
      key: 'ENG-7',
      workId: work,
      tracker: { connectionId: linear, kind: 'work', id: 'ENG-7', url: 'https://linear.app/x/issue/ENG-7' },
      pr: 31,
    });
  });

  it('finds no closed work for an open one, another workspace or a repo the person does not see', async () => {
    await addWork('ENG-8', 'in_progress', { connection: linear });
    await addWork('ENG-9', 'done', { connection: linear });

    const open = await closedWork(db, 'tienda/ENG-8', [REPO]);
    const otherWorkspace = await closedWork(db, 'otro/ENG-9', [REPO]);
    const unseen = await closedWork(db, 'tienda/ENG-9', ['northwind/shoppingcart']);

    expect([open, otherWorkspace, unseen]).toEqual([null, null, null]);
  });

  it('finds the issue of a slice of a done work, with its own PR, so its page still opens once the spec ends', async () => {
    // Arrange: ENG-7 done, its second slice's issue ENG-11; ENG-8 goes on, with ENG-12.
    const done = await addWork('ENG-7', 'done', { connection: linear });
    await addTask(done, 1, 'merged', `${REPO}#30`);
    await addTask(done, 2, 'merged', `${REPO}#31`);
    const going = await addWork('ENG-8', 'in_progress', { connection: linear });
    await addTask(going, 1, 'in_review', `${REPO}#32`);
    const child = async (work: string, position: number, key: string) => {
      const task = await db.selectFrom('tasks').select('id').where('work_id', '=', work).where('position', '=', position).executeTakeFirstOrThrow();
      await db
        .insertInto('external_refs')
        .values({
          entity_type: 'task',
          entity_id: task.id,
          connection_id: linear,
          kind: 'work',
          external_id: `uuid-${key}`,
          key,
          url: `https://linear.app/x/issue/${key}`,
        })
        .execute();
    };
    await child(done, 2, 'ENG-11');
    await child(going, 1, 'ENG-12');

    // Act
    const found = await closedSlice(db, 'tienda/ENG-11', [REPO]);
    const others = [
      await closedSlice(db, 'tienda/ENG-12', [REPO]),
      await closedSlice(db, 'otro/ENG-11', [REPO]),
      await closedSlice(db, 'tienda/ENG-11', ['northwind/shoppingcart']),
    ];

    // Assert
    expect(found).toEqual({
      repo: REPO,
      key: 'ENG-11',
      workId: done,
      tracker: { connectionId: linear, kind: 'work', id: 'uuid-ENG-11', url: 'https://linear.app/x/issue/ENG-11' },
      pr: 31,
    });
    expect(others).toEqual([null, null, null]);
  });

  it('tells the work a PR belongs to, by any of its slices', async () => {
    const work = await addWork('ENG-10', 'in_progress', { connection: linear });
    await addTask(work, 1, 'merged', `${REPO}#40`);
    await addTask(work, 2, 'in_review', `${REPO}#41`);

    const first = await workOfChange(db, REPO, 40);
    const second = await workOfChange(db, REPO, 41);
    const none = await workOfChange(db, REPO, 42);

    expect([first, second, none]).toEqual([work, work, null]);
  });
});
