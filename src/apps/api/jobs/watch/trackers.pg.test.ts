import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { LiveEvent } from '@platform/events/bus.js';
import { FakeIssues } from '@platform/integrations/fakes/issues.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import { callsOf, countCall, flushCalls } from '@platform/integrations/calls.js';
import { openChanges } from '@domains/model/watched.js';
import { SLOW_MS, SOON_MS, VIEWED_MS, WORKING_EVERY_MS } from './cadence.js';
import { learnChecks, openWorkKey, openWorkOf, touchViewing, typicalChecks, viewingNow, workingNow, WORKING_MS } from './store.js';
import { TrackerWatch } from './trackers.js';

vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));

const T0 = Date.parse('2026-12-22T12:00:00Z');
const REPO = 'northwind/shoppingcart';

// What changes in Linear or JIRA outside ronin (#1293), against a real
// Postgres, with a fake tracker.
describe.skipIf(!TEST_DATABASE_URL)('the watch of the trackers', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let linear: string;
  let project: string;
  let workspace: string;
  let issues: FakeIssues;
  let told: LiveEvent[];
  let ticked: string[];
  let viewing: Set<string>;
  let working: Set<string>;
  let watch: TrackerWatch;

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of ['sync_cursors', 'blocks', 'external_refs', 'changes', 'works', 'projects', 'workspaces', 'connections'] as const) {
      await db.deleteFrom(table).execute();
    }
    const one = async (integration: string, roles: Array<'issues' | 'code'>) =>
      (
        await db
          .insertInto('connections')
          .values({ integration, name: integration, roles, actor_profile: 'service_account', config: '{}' })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;
    linear = await one('linear', ['issues']);
    const github = await one('github', ['code']);
    workspace = (
      await db
        .insertInto('workspaces')
        .values({ slug: 'northwind', name: 'Northwind', issues_scope: '{}', issues_connection_id: linear, code_connection_id: github })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    project = (await db.insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).returning('id').executeTakeFirstOrThrow()).id;

    issues = new FakeIssues({ connectionId: linear });
    [told, ticked, viewing, working] = [[], [], new Set(), new Set()];
    watch = new TrackerWatch({
      db,
      resolve: async () => issues,
      viewing: async () => viewing,
      working: async () => working,
      tell: (event) => void told.push(event),
      tick: async (repo) => void ticked.push(repo),
    });
  });

  // An issue of the tracker with its work in the model.
  async function delegated(): Promise<{ id: string; ref: { connectionId: string; kind: 'work'; id: string }; key: string }> {
    const work = await issues.create({ project: { repo: REPO }, title: 'El total', body: '' }, 'k1');
    const { id } = await db
      .insertInto('works')
      .values({ workspace_id: workspace, project_id: project, key: work.key, title: 'El total', origin: 'assigned', state: 'in_progress', options: '{}' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db
      .insertInto('external_refs')
      .values({ entity_type: 'work', entity_id: id, connection_id: linear, kind: 'work', external_id: work.ref.id, url: null })
      .execute();

    return { id, ref: { connectionId: linear, kind: 'work', id: work.ref.id }, key: work.key };
  }

  // Where the tick's last read of the tracker got to.
  async function readByTheTick(): Promise<void> {
    const { next } = await issues.changedSince(null);
    await db
      .insertInto('sync_cursors')
      .values({ connection_id: linear, scope: `ingest:${REPO}`, cursor: next })
      .execute();
  }

  it('starts where the tick got to, and says only what changed after', async () => {
    // Arrange
    const { ref, key } = await delegated();
    await readByTheTick();
    await watch.pass(T0);
    const before = [told.length, ticked.length];
    await issues.updateBody(ref, 'No aplica el descuento');

    // Act
    await watch.pass(T0 + SLOW_MS);

    // Assert
    expect(before).toEqual([0, 0]);
    expect(told).toEqual([{ type: 'tracker', repo: REPO, items: [`northwind/${key}`] }]);
    expect(ticked).toEqual([REPO]);
  });

  it('asks for nothing of a tracker nobody read yet: it would bring all of it', async () => {
    // Arrange
    await delegated();
    const read = vi.spyOn(issues, 'changedSince');

    // Act
    await watch.pass(T0);

    // Assert
    expect(read).not.toHaveBeenCalled();
  });

  it('tells the dashboard of an issue ronin does not have, without a tick', async () => {
    // Arrange
    await readByTheTick();
    await issues.create({ project: { repo: REPO }, title: 'Cupones', body: '' }, 'k2');

    // Act
    await watch.pass(T0);

    // Assert
    expect(told).toHaveLength(1);
    expect(ticked).toEqual([]);
  });

  it('asks more often with the dashboard open, and at once when it opens', async () => {
    // Arrange
    await readByTheTick();
    const read = vi.spyOn(issues, 'changedSince');
    await watch.pass(T0);
    viewing = new Set([REPO]);

    // Act
    await watch.pass(T0 + 5_000);
    await watch.pass(T0 + 10_000);
    await watch.pass(T0 + 5_000 + VIEWED_MS);

    // Assert
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('sees the answer a blocked work waits for', async () => {
    // Arrange
    const { id, ref, key } = await delegated();
    await db.insertInto('blocks').values({ entity_type: 'work', entity_id: id, reason: 'labeled', detail: '¿Con IVA?', unblock: '{}' }).execute();
    await watch.pass(T0);
    await issues.comment(ref, 'Con IVA', 'c1');

    // Act
    await watch.pass(T0 + 2 * SOON_MS);

    // Assert
    expect(told).toEqual([{ type: 'tracker', repo: REPO, items: [`northwind/${key}`] }]);
    expect(ticked).toEqual([REPO]);
  });

  it('sees a comment on a work whose page is open, without a tick', async () => {
    // Arrange
    const { ref, key } = await delegated();
    const item = `northwind/${key}`;
    viewing.add(openWorkKey({ connectionId: linear, externalId: ref.id, repo: REPO, item }));
    await watch.pass(T0);
    await issues.comment(ref, '¿Y el envío?', 'c1');

    // Act
    await watch.pass(T0 + SOON_MS);

    // Assert
    expect(told).toEqual([{ type: 'tracker', repo: REPO, items: [item] }]);
    expect(ticked).toEqual([]);
  });

  it('asks for the comments of a page only while it is open, and sees on opening it again what came meanwhile', async () => {
    // Arrange
    const { ref, key } = await delegated();
    const item = `northwind/${key}`;
    const open = openWorkKey({ connectionId: linear, externalId: ref.id, repo: REPO, item });
    viewing.add(open);
    await watch.pass(T0);
    viewing.delete(open);
    await issues.comment(ref, '¿Y el envío?', 'c1');

    // Act
    await watch.pass(T0 + SOON_MS);
    const closed = [...told];
    viewing.add(open);
    await watch.pass(T0 + 5 * 60_000);

    // Assert
    expect(closed).toEqual([]);
    expect(told).toEqual([{ type: 'tracker', repo: REPO, items: [item] }]);
  });

  it('goes on asking for the comments of a work someone was working with, and at once when its page opens again', async () => {
    // Arrange
    const { ref, key } = await delegated();
    const item = `northwind/${key}`;
    const open = openWorkKey({ connectionId: linear, externalId: ref.id, repo: REPO, item });
    working.add(open);
    await watch.pass(T0);
    await issues.comment(ref, '¿Y el envío?', 'c1');

    // Act
    await watch.pass(T0 + SLOW_MS);
    const early = told.length;
    await watch.pass(T0 + WORKING_EVERY_MS);
    const background = told.length;
    await issues.comment(ref, '¿Y el cupón?', 'c2');
    [viewing, working] = [new Set([open]), new Set()];
    await watch.pass(T0 + WORKING_EVERY_MS + 5_000);

    // Assert
    expect([early, background, told.length]).toEqual([0, 1, 2]);
    expect(told.at(-1)).toEqual({ type: 'tracker', repo: REPO, items: [item] });
  });

  it('does not tell of an open page whose comments did not move', async () => {
    // Arrange
    const { ref, key } = await delegated();
    viewing.add(openWorkKey({ connectionId: linear, externalId: ref.id, repo: REPO, item: `northwind/${key}` }));

    // Act
    await watch.pass(T0);
    await watch.pass(T0 + SOON_MS);

    // Assert
    expect(told).toEqual([]);
  });

  it('goes on after a read that failed', async () => {
    // Arrange
    await readByTheTick();
    issues.failures.failNext('changedSince', new IntegrationError('transient', 'caído'));
    await watch.pass(T0);
    await issues.create({ project: { repo: REPO }, title: 'Cupones', body: '' }, 'k2');

    // Act
    await watch.pass(T0 + 60_000);

    // Assert
    expect(told).toHaveLength(1);
  });

  it('takes from the model the open pull requests, with the head it has', async () => {
    // Arrange
    const add = async (number: number, state: 'open' | 'merged') => {
      const { id } = await db
        .insertInto('changes')
        .values({ project_id: project, branch: `ronin/${number}`, state, head_sha: 'a1' })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('external_refs')
        .values({ entity_type: 'change', entity_id: id, connection_id: linear, kind: 'change', external_id: `${REPO}#${number}` })
        .execute();
    };
    await add(7, 'open');
    await add(8, 'merged');

    // Act and assert
    expect(await openChanges(db)).toEqual([{ repo: REPO, number: 7, headSha: 'a1' }]);
  });
});

describe.skipIf(!TEST_DATABASE_URL)('what the periodic queries keep', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  it('knows what someone has open, until they close it', async () => {
    // Act
    touchViewing(db, [REPO, `${REPO}#7`], T0);
    await vi.waitFor(async () => expect((await viewingNow(db, T0)).size).toBe(2));

    // Assert
    expect([...(await viewingNow(db, T0 + 30_000))].sort()).toEqual([REPO, `${REPO}#7`]);
    expect((await viewingNow(db, T0 + 2 * 60_000)).size).toBe(0);
  });

  it('knows what someone was working with once they left, without the repositories, for a few hours', async () => {
    // Arrange
    await db.deleteFrom('viewing').execute();
    const at = T0 + 60 * 60_000;
    const work = openWorkKey({ connectionId: '5', externalId: 'a695cef4', repo: REPO, item: 'northwind/ENG-12' });

    // Act
    touchViewing(db, [REPO, `${REPO}#8`, work], at);
    await vi.waitFor(async () => expect((await viewingNow(db, at)).size).toBe(3));

    // Assert
    expect((await workingNow(db, at + 30_000)).size).toBe(0);
    expect([...(await workingNow(db, at + 10 * 60_000))].sort()).toEqual([`${REPO}#8`, work].sort());
    expect((await workingNow(db, at + WORKING_MS + 1)).size).toBe(0);
  });

  it("reads back the key of a work's open page, and nothing else", () => {
    // Arrange
    const work = { connectionId: '5', externalId: 'a695cef4', repo: REPO, item: 'northwind/ENG-12' };

    // Act
    const back = openWorkOf(openWorkKey(work));

    // Assert
    expect(back).toEqual(work);
    expect(openWorkOf(REPO)).toBeNull();
    expect(openWorkOf(`${REPO}#7`)).toBeNull();
  });

  it("leans to the last times of a repository's checks", async () => {
    // Act
    await learnChecks(db, REPO, 400_000);
    await learnChecks(db, REPO, 500_000);

    // Assert
    expect(await typicalChecks(db)).toEqual(new Map([[REPO, 430_000]]));
  });

  it('adds up the calls of each hour, from every process', async () => {
    // Arrange
    countCall('github', false, T0);
    countCall('github', true, T0 + 1_000);
    await flushCalls(db);
    countCall('github', true, T0 + 2_000);
    countCall('linear', false, T0 + 60 * 60_000);

    // Act
    await flushCalls(db);

    // Assert
    expect(await callsOf(db, T0 + 5_000)).toEqual([{ integration: 'github', calls: 3, unchanged: 2 }]);
    expect(await callsOf(db, T0 + 60 * 60_000)).toEqual([{ integration: 'linear', calls: 1, unchanged: 0 }]);
  });
});
