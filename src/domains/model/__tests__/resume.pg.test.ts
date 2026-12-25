import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@platform/db/db.js';
import type { WorkState } from '@platform/db/schema.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { delegateWork, closedWorkView, NOTHING_LEFT } from '../resume.js';
import { ModelWrites } from '../writes.js';

// How each pull request is now on GitHub, by its number: open unless it says so.
const github = vi.hoisted(() => ({ states: {} as Record<number, 'merged' | 'closed'> }));
vi.mock('@platform/integrations/registry/registry.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@platform/integrations/registry/registry.js')>()),
  connectionRegistry: () => ({
    resolve: async () => ({
      getChanges: async (refs: Array<{ id: string }>) => refs.map((r) => ({ state: github.states[Number(r.id.split('#')[1])] ?? 'open' })),
    }),
  }),
}));
vi.mock('@platform/state/local-state.js', () => ({ getBlocks: async () => ({}) }));

const REPO = 'northwind/shoppingcart';

// A work that ended, taken up again by a person (#1423), against a real Postgres.
describe.skipIf(!TEST_DATABASE_URL)('a work done or discarded, taken up again', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let conn: string;
  let work: string;
  let tick: ModelWrites;
  let dashboard: ModelWrites;

  const resume = (opts: Parameters<typeof delegateWork>[5] = {}) => delegateWork(db, dashboard, REPO, 12, 'ana', opts);
  const row = () => db.selectFrom('works').select(['state', 'closed_at', 'options', 'attempts']).where('id', '=', work).executeTakeFirstOrThrow();
  const parts = () => db.selectFrom('tasks').select(['position', 'title', 'state', 'depends_on']).where('work_id', '=', work).orderBy('position').execute();
  const pr = (number: number, index = 0) => ({
    number,
    url: `https://github.com/${REPO}/pull/${number}`,
    branch: `ronin/12/slice-${index + 1}`,
    draft: false,
    headSha: 'abc',
  });
  // Its fix, with its pull request open.
  const fixed = async () => {
    await tick.state(12, 'ready');
    await tick.seedTask(12, 'Fix — El total');
    await tick.state(12, 'in-progress');
    await tick.slicePr(12, 0, pr(7));
  };
  const planned = async (titles: string[]) => {
    await tick.planTasks(
      12,
      titles.map((title, i) => ({ title, body: `Qué hacer en ${title}`, dependsOn: i ? [i] : [] })),
    );
    await tick.state(12, 'in-progress');
  };

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  beforeEach(async () => {
    github.states = {};
    for (const table of ['outbox', 'events', 'blocks', 'external_refs', 'tasks', 'changes', 'works', 'projects', 'workspaces', 'connections'] as const)
      await db.deleteFrom(table).execute();
    const id = async (query: { executeTakeFirstOrThrow: () => Promise<{ id: string }> }) => (await query.executeTakeFirstOrThrow()).id;
    conn = await id(
      db
        .insertInto('connections')
        .values({ integration: 'github', name: 'GitHub', roles: ['issues', 'code'], actor_profile: 'service_account', config: '{}' })
        .returning('id'),
    );
    const workspace = await id(db.insertInto('workspaces').values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}' }).returning('id'));
    const project = await id(db.insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).returning('id'));
    work = await id(
      db
        .insertInto('works')
        .values({ workspace_id: workspace, project_id: project, title: 'El total', origin: 'assigned', state: 'new', options: '{}' })
        .returning('id'),
    );
    await db
      .insertInto('external_refs')
      .values({ entity_type: 'work', entity_id: work, connection_id: conn, kind: 'work', external_id: `${REPO}#12` })
      .execute();
    tick = new ModelWrites({ db, repo: REPO, source: 'tick' });
    dashboard = new ModelWrites({ db, repo: REPO, source: 'dashboard' });
  });

  it('waits to start again, without its pause, its attempts nor its end, and its tracker shows it', async () => {
    // Arrange
    await tick.state(12, 'ready');
    await tick.countAttempt(12);
    await dashboard.pause(12, 'ana', { reason: 'Falta el diseño' });
    await dashboard.close(12, 'discarded', 'ana');

    // Act
    const before = await closedWorkView(db, work);
    await resume({ base: 'release/2.3' });

    // Assert
    expect(before).toEqual({ as: 'discarded' });
    expect(await row()).toMatchObject({ state: 'ready', closed_at: null, attempts: 0, options: { base: { branch: 'release/2.3' } } });
    expect((await row()).options).not.toHaveProperty('paused');
    expect(await closedWorkView(db, work)).toBeNull();
    const last = await db.selectFrom('outbox').select('payload').where('operation', '=', 'issues.reflectState').orderBy('id', 'desc').executeTakeFirst();
    expect(last!.payload).toMatchObject({ reflection: { state: 'ready', blocked: false } });
  });

  it('goes on with the pull request it left open, on the branch it had', async () => {
    // Arrange
    await fixed();
    await dashboard.close(12, 'discarded', 'ana');

    // Act
    const before = await closedWorkView(db, work);
    await resume({ base: 'release/2.3' });
    await tick.seedTask(12, 'Fix — El total');
    await tick.state(12, 'in-progress');

    // Assert
    expect(before).toEqual({ as: 'discarded', onChange: 7 });
    expect(await parts()).toMatchObject([{ position: 1, state: 'in_review' }]);
    expect(await row()).toMatchObject({ state: 'in_review' });
    expect((await row()).options).not.toHaveProperty('base');
  });

  it('is fixed again in another part when its pull request was closed, also if nobody noted it', async () => {
    // Arrange
    await fixed();
    await dashboard.close(12, 'discarded', 'ana');
    github.states = { 7: 'closed' };

    // Act
    await resume();

    // Assert
    expect(await parts()).toMatchObject([
      { position: 1, title: 'Fix — El total', state: 'discarded' },
      { position: 2, title: 'Fix — El total', state: 'pending' },
    ]);
    expect(await db.selectFrom('changes').select('state').execute()).toEqual([{ state: 'closed' }]);
  });

  it('is fixed again in another part once its fix merged, and what merged stays', async () => {
    // Arrange
    await fixed();
    await tick.sliceMerged(12, 0, 7);
    await tick.finishMerged(12);

    // Act
    await resume();

    // Assert
    expect(await parts()).toMatchObject([
      { position: 1, state: 'merged' },
      { position: 2, title: 'Fix — El total', state: 'pending' },
    ]);
    expect(await row()).toMatchObject({ state: 'ready', options: { fixAt: 2 } });
  });

  it('does again only the closed part of a plan, before the ones that wait for it, and it keeps its issue', async () => {
    // Arrange
    await planned(['Uno', 'Dos', 'Tres']);
    await tick.slicePr(12, 0, pr(7));
    await tick.sliceMerged(12, 0, 7);
    await tick.slicePr(12, 1, pr(8, 1));
    const second = await db.selectFrom('tasks').select('id').where('position', '=', 2).executeTakeFirstOrThrow();
    await db
      .insertInto('external_refs')
      .values({ entity_type: 'task', entity_id: second.id, connection_id: conn, kind: 'work', external_id: `${REPO}#21` })
      .execute();
    await dashboard.close(12, 'discarded', 'ana');
    github.states = { 8: 'closed' };

    // Act
    await resume();

    // Assert
    expect(await parts()).toEqual([
      { position: 1, title: 'Uno', state: 'merged', depends_on: [] },
      { position: 2, title: 'Dos', state: 'discarded', depends_on: [1] },
      { position: 3, title: 'Dos', state: 'pending', depends_on: [1] },
      { position: 4, title: 'Tres', state: 'pending', depends_on: [3] },
    ]);
    expect((await row()).state).toBe('in_progress');
    const child = await db.selectFrom('external_refs').select('entity_id').where('external_id', '=', `${REPO}#21`).executeTakeFirstOrThrow();
    const again = await db.selectFrom('tasks').select('id').where('position', '=', 3).executeTakeFirstOrThrow();
    expect(child.entity_id).toBe(again.id);
  });

  it('isn’t with every part of its plan done', async () => {
    // Arrange
    await planned(['Uno']);
    await tick.slicePr(12, 0, pr(7));
    await tick.sliceMerged(12, 0, 7);
    await tick.finishMerged(12);

    // Act
    const view = await closedWorkView(db, work);
    const refused = resume();

    // Assert
    expect(view).toEqual({ as: 'done', stop: NOTHING_LEFT });
    await expect(refused).rejects.toThrow(NOTHING_LEFT);
    expect((await row()).state).toBe('done');
  });

  it('starts only when a person takes it up: what a run or a delegation of ronin’s writes doesn’t', async () => {
    // Arrange
    await dashboard.close(12, 'discarded', 'ana');

    // Act
    await tick.state(12, 'in-progress');
    const delegated = dashboard.delegate(12, null);

    // Assert
    await expect(delegated).rejects.toThrow();
    expect((await row()).state).toBe('discarded' satisfies WorkState);
  });

  it('leaves a discarded part as it is when its old pull request moves again', async () => {
    // Arrange
    await fixed();
    await dashboard.close(12, 'discarded', 'ana');
    github.states = { 7: 'closed' };
    await resume();

    // Act
    await tick.slicePr(12, 0, pr(7));
    await tick.sliceMerged(12, 0, 7);

    // Assert
    expect((await parts()).map((p) => p.state)).toEqual(['discarded', 'pending']);
    expect(await tick.slices(12)).toMatchObject([{ index: 0, discarded: true }, { index: 1 }]);
  });
});
