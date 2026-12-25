import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import type { WorkState } from '@platform/db/schema.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { ProjectBlocker } from '@platform/integrations/contract/projects.js';
import { delegatedIssues } from '@domains/model/ingest.js';
import {
  createGroup,
  failOrder,
  forgetPreviews,
  getGroup,
  leaveGroup,
  ordersOf,
  retryOrders,
  saveOrder,
  startAnyway,
  takePreview,
  waitsOfWorks,
} from '../store.js';
import type { Wait } from '../types.js';

const REPO = 'northwind/shoppingcart';

// Issues delegated together (#1146), against a real Postgres: which ones the
// tick takes, while their order isn't known and once each one waits for another.
describe.skipIf(!TEST_DATABASE_URL)('the groups of delegated issues', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let conn: string;
  let workspace: string;
  let repo: string;
  let project: string;

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of ['work_groups', 'external_refs', 'works', 'tracker_projects', 'projects', 'workspaces', 'connections'] as const)
      await db.deleteFrom(table).execute();
    conn = (
      await db
        .insertInto('connections')
        .values({ integration: 'jira', name: 'JIRA', roles: ['issues'], actor_profile: 'personal', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    workspace = (await db.insertInto('workspaces').values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow()).id;
    repo = (await db.insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).returning('id').executeTakeFirstOrThrow()).id;
    project = (
      await db
        .insertInto('tracker_projects')
        .values({
          workspace_id: workspace,
          connection_id: conn,
          external_id: '100',
          kind: 'epic',
          key: 'SAN-20',
          title: 'Pagos',
          url: '',
          repo: REPO,
          children: children(),
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
  });

  const children = (done: number[] = []) => JSON.stringify([1, 2, 3, 4].map((n) => ({ ref: { id: String(n) }, key: `SAN-${n}`, done: done.includes(n) })));
  const work = async (n: number, state: WorkState = 'ready') => {
    const { id } = await db
      .insertInto('works')
      .values({ workspace_id: workspace, project_id: repo, key: `SAN-${n}`, title: `Paso ${n}`, origin: 'assigned', state, options: '{}' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('external_refs')
      .values({ entity_type: 'work', entity_id: id, connection_id: conn, kind: 'work', external_id: String(n) })
      .execute();

    return String(id);
  };
  const asked = (ns: number[], over: { blockers?: ProjectBlocker[]; preview?: boolean; said?: string } = {}) => ({
    projectId: project,
    connectionId: conn,
    repo: REPO,
    by: 'ana',
    said: '',
    items: ns.map((n) => ({ externalId: String(n), key: `SAN-${n}` })),
    blockers: [],
    preview: false,
    ...over,
  });
  const wait = (issue: number, needs: number, source: Wait['source'] = 'read'): Wait => ({
    issue: String(issue),
    needs: String(needs),
    needsKey: `SAN-${needs}`,
    why: 'Usa su tabla',
    source,
  });
  const taken = async () => (await delegatedIssues(db, REPO)).map((w) => w.key).sort();

  it('starts none while their order is worked out, nor if it couldn’t be; one delegated alone goes on', async () => {
    // Arrange
    await Promise.all([1, 2, 4].map((n) => work(n)));
    const group = await createGroup(db, asked([1, 2]));

    // Act
    const reading = await taken();
    await failOrder(db, group, 'pasó su tiempo');
    const failed = await taken();

    // Assert
    expect(reading).toEqual(['SAN-4']);
    expect(failed).toEqual(['SAN-4']);
    expect(await getGroup(db, group)).toMatchObject({ state: 'failed', error: 'pasó su tiempo', by: 'ana' });
  });

  it('starts each one once what it needs is done, in ronin or in the tracker, and not when it’s discarded', async () => {
    // Arrange
    const first = await work(1);
    await Promise.all([work(2), work(3)]);
    const group = await createGroup(db, asked([1, 2, 3]));
    await saveOrder(db, group, [wait(2, 1), wait(3, 2)]);
    const move = (state: WorkState) => db.updateTable('works').set({ state }).where('id', '=', first).execute();

    // Act
    const ordered = await taken();
    await move('discarded');
    const discarded = await taken();
    await move('done');
    const merged = await taken();
    await db
      .updateTable('tracker_projects')
      .set({ children: children([2]) })
      .execute();
    const byTracker = await taken();

    // Assert
    expect(ordered).toEqual(['SAN-1']);
    expect(discarded).toEqual([]);
    expect(merged).toEqual(['SAN-2']);
    expect(byTracker).toEqual(['SAN-2', 'SAN-3']);
  });

  it('waits for what the tracker says is blocked, even alone, and for an issue nobody delegated; not for one of another project', async () => {
    // Arrange
    const id = await work(2);

    // Act
    const group = await createGroup(
      db,
      asked([2], {
        blockers: [
          { work: '2', needs: '1' },
          { work: '2', needs: '77' },
        ],
      }),
    );

    // Assert
    expect(await getGroup(db, group)).toMatchObject({ state: 'ready', waits: [{ needs: '1', source: 'tracker' }] });
    expect(await taken()).toEqual([]);
    expect(await waitsOfWorks(db, REPO)).toEqual(new Map([[id, ['SAN-1']]]));
  });

  it('starts one without waiting when someone says so, and a whole group without its order', async () => {
    // Arrange
    await Promise.all([1, 2, 3].map((n) => work(n)));
    const group = await createGroup(db, asked([1, 2, 3]));
    await saveOrder(db, group, [wait(2, 1), wait(3, 1)]);

    // Act
    const repos = await startAnyway(db, project, ['3'], 'beto');
    const one = await taken();
    await db.updateTable('work_groups').set({ state: 'failed' }).execute();
    await startAnyway(db, project, ['1', '2', '3'], 'beto');

    // Assert
    expect(repos).toEqual([REPO]);
    expect(one).toEqual(['SAN-1', 'SAN-3']);
    expect(await taken()).toEqual(['SAN-1', 'SAN-2', 'SAN-3']);
    expect((await ordersOf(db, project)).waits).toEqual([]);
  });

  it('holds nothing for an order read before delegating, which is the group’s if the same ones are delegated', async () => {
    // Arrange
    await Promise.all([1, 2].map((n) => work(n)));
    const preview = await createGroup(db, asked([1, 2], { preview: true, said: 'SAN-1 va antes' }));
    await saveOrder(db, preview, [wait(2, 1, 'person')]);
    const before = await taken();

    // Act
    const others = [await takePreview(db, asked([1, 2])), await takePreview(db, asked([1, 2, 3], { said: 'SAN-1 va antes' }))];
    const same = await takePreview(db, asked([2, 1], { said: 'SAN-1 va antes' }));

    // Assert
    expect(before).toEqual(['SAN-1', 'SAN-2']);
    expect(others).toEqual([null, null]);
    expect(same).toBe(preview);
    expect(await taken()).toEqual(['SAN-1']);
    expect((await ordersOf(db, project)).waits).toMatchObject([{ issue: '2', needs: '1', source: 'person', by: 'ana' }]);
  });

  it('leaves out what couldn’t be delegated, counts only an issue’s last group, and never leaves two waiting for each other', async () => {
    // Arrange
    await Promise.all([1, 2, 3].map((n) => work(n)));
    const first = await createGroup(db, asked([1, 2]));
    await saveOrder(db, first, [wait(1, 3)]);

    // Act
    const second = await createGroup(db, asked([2, 3]));
    await saveOrder(db, second, [wait(3, 1), wait(3, 2)]);
    await leaveGroup(db, second, ['2']);

    // Assert
    expect((await getGroup(db, first))?.items).toEqual([{ externalId: '1', key: 'SAN-1' }]);
    expect(await getGroup(db, second)).toMatchObject({ items: [{ key: 'SAN-3' }], waits: [{ needs: '2' }] });
    await leaveGroup(db, second, ['3']);
    expect(await getGroup(db, second)).toBeNull();
  });

  it('reads again what failed, saves nothing over one already started, and forgets old previews', async () => {
    // Arrange
    const group = await createGroup(db, asked([1, 2]));
    const old = await createGroup(db, asked([1, 2], { preview: true }));
    await db
      .updateTable('work_groups')
      .set({ created_at: new Date(Date.now() - 48 * 3600e3).toISOString() } as never)
      .execute();
    await failOrder(db, group, 'x');

    // Act
    const saved = await saveOrder(db, group, [wait(2, 1)]);
    const again = await retryOrders(db, project);
    await forgetPreviews(db);

    // Assert
    expect(saved).toBe(false);
    expect(again).toEqual([group]);
    expect(await getGroup(db, old)).toBeNull();
    expect(await getGroup(db, group)).toMatchObject({ state: 'reading', error: null });
  });
});
