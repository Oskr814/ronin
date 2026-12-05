import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { IssuesIntegration } from '@platform/integrations/contract/issues.js';
import { FakeIssues } from '@platform/integrations/fakes/issues.js';

// The registry gives the workspace's tracker: the fake, as Linear.
const tracker = vi.hoisted(() => ({ issues: null as IssuesIntegration | null, asked: [] as string[] }));
vi.mock('@platform/integrations/registry/registry.js', () => ({
  connectionRegistry: () => ({
    resolve: async (id: string) => {
      tracker.asked.push(id);
      return tracker.issues;
    },
    forget: () => {},
  }),
}));

vi.mock('@platform/agents/repo-context.js', () => ({ activeRepo: () => ({ productRepo: 'northwind/shoppingcart' }) }));

const { adoptRepoIssue, createTrackerWork, delegateRepoIssue, otherTracker, repoTracker } = await import('../tracker-work.js');
const { setDb } = await import('@platform/db/db.js');

// A work ronin creates (#501, B7a), against a real Postgres: in the tracker
// of the repo's workspace, once per key, and in the model right there, with
// its origin.
describe.skipIf(!TEST_DATABASE_URL)('createTrackerWork', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let fake: FakeIssues;
  let conn: string;
  let workspace: string;
  const REPO = 'northwind/shoppingcart';

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of [
      'outbox',
      'events',
      'blocks',
      'external_refs',
      'tasks',
      'works',
      'requests',
      'projects',
      'workspaces',
      'connections',
      'users',
    ] as const)
      await db.deleteFrom(table).execute();
    tracker.asked.length = 0;
    conn = (
      await db
        .insertInto('connections')
        .values({ integration: 'linear', name: 'Linear', roles: ['issues'], actor_profile: 'personal', credential_kind: 'api_key', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    fake = new FakeIssues({ connectionId: conn });
    tracker.issues = fake;
    workspace = (
      await db
        .insertInto('workspaces')
        .values({ slug: 'default', name: 'Tienda', issues_connection_id: conn, issues_scope: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db.insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).execute();
  });

  it("creates it in the workspace's tracker and in the model, with its origin and options, once per key", async () => {
    const input = { title: 'Pantalla de cupones', body: 'Lo que encontró la exploración', labels: ['ronin:propuesta'] };

    const first = await createTrackerWork(db, REPO, input, 'finding:cupones', { origin: 'exploration', options: { finding: 'cupones' }, by: 'ana' });
    const again = await createTrackerWork(db, REPO, input, 'finding:cupones', { origin: 'exploration', options: { finding: 'cupones' }, by: 'ana' });

    expect(tracker.asked).toEqual([conn, conn]);
    expect(first.created).toBe(true);
    expect(again).toMatchObject({ id: first.id, created: false });
    expect(again.work.ref.id).toBe(first.work.ref.id);
    expect(fake.world.created(first.work.ref)).toEqual({ labels: ['ronin:propuesta'], project: REPO });
    const works = await db.selectFrom('works').select(['id', 'key', 'title', 'origin', 'state', 'options', 'request_id']).execute();
    expect(works).toEqual([
      {
        id: first.id,
        key: first.work.key,
        title: 'Pantalla de cupones',
        origin: 'exploration',
        state: 'new',
        options: { finding: 'cupones' },
        request_id: null,
      },
    ]);
    const ref = await db.selectFrom('external_refs').select(['entity_id', 'connection_id', 'external_id']).executeTakeFirstOrThrow();
    expect(ref).toEqual({ entity_id: first.id, connection_id: conn, external_id: first.work.ref.id });
    const events = await db.selectFrom('events').select(['kind', 'payload']).execute();
    expect(events).toEqual([{ kind: 'work.created', payload: { ref: first.work.key, repo: REPO, by: 'ana', origin: 'exploration' } }]);
  });

  it("keeps a request's work tied to its request", async () => {
    const requester = (await db.insertInto('users').values({ name: 'Persona del portal' }).returning('id').executeTakeFirstOrThrow()).id;
    const request = (
      await db
        .insertInto('requests')
        .values({ workspace_id: workspace, channel: 'portal', requester_id: requester, title: 'Exportar pedidos', state: 'open', data: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;

    const { id } = await createTrackerWork(db, REPO, { title: 'Exportar pedidos', body: 'En CSV' }, `request:${request}`, {
      origin: 'request',
      requestId: request,
      by: null,
    });

    const work = await db.selectFrom('works').select(['origin', 'request_id']).where('id', '=', id).executeTakeFirstOrThrow();
    expect(work).toEqual({ origin: 'request', request_id: request });
  });

  it('says so when the repo has no project, or its workspace no issues integration, and creates nothing', async () => {
    await db.updateTable('workspaces').set({ issues_connection_id: null }).execute();

    await expect(createTrackerWork(db, 'contoso/contoso', { title: 'A', body: '' }, 'k-1', { by: null })).rejects.toThrow('no está en ningún workspace');
    await expect(createTrackerWork(db, REPO, { title: 'A', body: '' }, 'k-1', { by: null })).rejects.toThrow('no tiene una integración de issues');

    expect(tracker.asked).toEqual([]);
    expect(await db.selectFrom('works').select('id').execute()).toEqual([]);
  });

  it("adopts one of the repo's GitHub issues as a spec's work, once, when the workspace's issues are GitHub's (B7b)", async () => {
    await db.updateTable('connections').set({ integration: 'github' }).execute();
    const issue = { connectionId: conn, kind: 'work', id: `${REPO}#7`, url: `https://github.com/${REPO}/issues/7` };
    tracker.issues = {
      get: async () => ({ ref: issue, key: `${REPO}#7`, title: 'El total', body: 'Que sume el IVA', url: issue.url }),
    } as never;

    const first = await adoptRepoIssue(db, REPO, 7, { origin: 'spec', by: 'ana' });
    const again = await adoptRepoIssue(db, REPO, 7, { origin: 'spec', by: 'ana' });

    expect([first, again]).toEqual([true, true]);
    const works = await db.selectFrom('works').select(['key', 'title', 'origin', 'state']).execute();
    expect(works).toEqual([{ key: `${REPO}#7`, title: 'El total', origin: 'spec', state: 'new' }]);
  });

  it("gives the workspace's tracker, whichever it is, and another tracker only when it isn't GitHub's (#838)", async () => {
    setDb(db);

    const linear = [await repoTracker(REPO), await otherTracker(REPO)];
    await db.updateTable('connections').set({ integration: 'github' }).execute();
    tracker.asked.length = 0;
    const github = [await repoTracker(REPO), await otherTracker(REPO)];
    const none = await repoTracker('contoso/contoso');

    expect(linear.map((t) => t?.integration)).toEqual(['linear', 'linear']);
    expect(github.map((t) => t?.integration ?? null)).toEqual(['github', null]);
    // GitHub's isn't connected only to say it isn't another one.
    expect(tracker.asked).toEqual([conn]);
    expect(none).toBeNull();
    setDb(null);
  });

  it("doesn't adopt a GitHub issue when the workspace's issues are another tracker's", async () => {
    const adopted = await adoptRepoIssue(db, REPO, 7, { origin: 'spec', by: 'ana' });

    expect(adopted).toBe(false);
    expect(tracker.asked).toEqual([]);
    expect(await db.selectFrom('works').select('id').execute()).toEqual([]);
  });

  it('hands one of the repo’s GitHub issues to ronin when it is a GitHub App: its work, delegated, once (#610)', async () => {
    await db.updateTable('connections').set({ integration: 'github' }).execute();
    const issue = { connectionId: conn, kind: 'work', id: `${REPO}#9`, url: `https://github.com/${REPO}/issues/9` };
    tracker.issues = {
      capabilities: { tasks: 'none' },
      get: async () => ({ ref: issue, key: `${REPO}#9`, title: 'De una exploración', body: 'F-0003', url: issue.url }),
    } as never;
    setDb(db);

    const first = await delegateRepoIssue(REPO, 9, { origin: 'exploration', options: { finding: 'tienda/F-0003' }, by: null });
    const delegated = (await db.selectFrom('works').select('state').executeTakeFirstOrThrow()).state;
    await db.updateTable('works').set({ state: 'in_progress' }).execute();
    const again = await delegateRepoIssue(REPO, 9, { origin: 'exploration', by: null });
    setDb(null);

    expect([first, again]).toEqual([true, true]);
    expect(await db.selectFrom('works').select(['origin', 'state', 'options']).execute()).toEqual([
      { origin: 'exploration', state: 'in_progress', options: { finding: 'tienda/F-0003' } },
    ]);
    expect(delegated).toBe('ready');
  });
});
