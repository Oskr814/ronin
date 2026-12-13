import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { ChangeActivity, WorkActivity } from '@platform/integrations/contract/activity.js';
import type { CodeIntegration } from '@platform/integrations/contract/code.js';
import type { Cursor } from '@platform/integrations/contract/common.js';
import type { IssuesIntegration } from '@platform/integrations/contract/issues.js';
import { readTeamData, roninName } from '../read.js';
import { lastSync, metricsWorkspaces, syncWorkspace } from '../sync.js';

// What Métricas knows of a workspace (#839): read from its tracker and its
// code host by the contract, kept in metrics_items, and read back with each
// person as ronin knows them. The integrations are fakes that say what
// they're asked.
describe.skipIf(!TEST_DATABASE_URL)("a workspace's work in Métricas", () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  const at = (iso: string) => new Date(iso);
  const work = (key: string, over: Partial<WorkActivity> = {}): WorkActivity => ({
    key,
    title: key,
    url: `https://linear.app/northwind/issue/${key}`,
    createdAt: at('2026-11-01T00:00:00Z'),
    updatedAt: at('2026-11-02T00:00:00Z'),
    closedAt: null,
    closedReason: null,
    assignees: [],
    labels: [],
    reopenedAt: [],
    ...over,
  });
  const change = (key: string, over: Partial<ChangeActivity> = {}): ChangeActivity => ({
    key,
    title: key,
    url: 'https://github.com/northwind/shoppingcart/pull/12',
    author: null,
    createdAt: at('2026-11-01T00:00:00Z'),
    updatedAt: at('2026-11-02T00:00:00Z'),
    mergedAt: null,
    closedAt: null,
    draft: false,
    readyAt: null,
    requests: [],
    reviews: [],
    closes: [],
    ...over,
  });

  it('keeps what the integrations told, goes on from their cursor, and names each person as ronin knows them, and ronin by the model', async () => {
    const linear = (
      await db
        .insertInto('connections')
        .values({ integration: 'linear', name: 'Linear', roles: ['issues'], actor_profile: 'personal', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const github = (
      await db
        .insertInto('connections')
        .values({ integration: 'github', name: 'GitHub', roles: ['code'], actor_profile: 'service_account', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const workspace = (
      await db
        .insertInto('workspaces')
        .values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}', issues_connection_id: linear, code_connection_id: github })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const project = (
      await db
        .insertInto('projects')
        .values({ workspace_id: workspace, repo: 'northwind/shoppingcart', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const ana = (await db.insertInto('users').values({ name: 'Ana', login: 'ana' }).returning('id').executeTakeFirstOrThrow()).id;
    await db.insertInto('identity_accounts').values({ user_id: ana, integration: 'github', external_id: '7', login: 'ana-dev' }).execute();
    await db
      .insertInto('users')
      .values({ name: 'Beto', login: 'beto', linear: JSON.stringify({ tienda: { id: 'lin-beto', name: 'Beto' } }) })
      .execute();
    const changeRow = (
      await db.insertInto('changes').values({ project_id: project, branch: 'ronin/12', state: 'merged', attempts: 2 }).returning('id').executeTakeFirstOrThrow()
    ).id;
    await db
      .insertInto('external_refs')
      .values({ entity_type: 'change', entity_id: changeRow, connection_id: github, kind: 'change', external_id: 'northwind/shoppingcart#12' })
      .execute();

    // ronin took ENG-2, though Linear has it assigned to Caro, the person of its key.
    await db
      .insertInto('works')
      .values({ workspace_id: workspace, project_id: project, key: 'ENG-2', title: 'ENG-2', origin: 'assigned', state: 'in_progress', options: '{}' })
      .execute();

    const asked: Array<Cursor | null> = [];
    const issues = {
      activity: async (cursor: Cursor | null) => {
        asked.push(cursor);
        const items = cursor
          ? [work('ENG-1', { title: 'El total, otra vez', updatedAt: at('2026-11-03T00:00:00Z'), assignees: [{ id: 'lin-beto', login: 'Beto' }] })]
          : [work('ENG-1', { assignees: [{ id: 'lin-beto', login: 'Beto' }] }), work('ENG-2', { assignees: [{ id: 'lin-caro', login: 'Caro' }] })];

        return { items, next: cursor ? 'c2' : 'c1', hasMore: false };
      },
    } as unknown as IssuesIntegration;
    const code = {
      activity: async () => ({
        items: [
          change('northwind/shoppingcart#12', {
            author: { id: '7', login: 'ana-dev' },
            mergedAt: at('2026-11-02T00:00:00Z'),
            closes: ['northwind/shoppingcart#3'],
          }),
          // ronin's App reviewed it: its bot is ronin's row.
          change('northwind/shoppingcart#13', {
            author: { id: '7', login: 'ana-dev' },
            reviews: [{ author: { id: '99', login: 'ronin-app' }, state: 'COMMENTED', at: at('2026-11-02T00:00:00Z') }],
          }),
        ],
        next: 'p1',
        hasMore: false,
      }),
      releases: async () => [{ tag: 'v1', publishedAt: at('2026-11-02T00:00:00Z'), prerelease: false }],
    } as unknown as CodeIntegration;
    const [ws] = await metricsWorkspaces(db);
    const deps = { db, issues: async () => issues, code: async () => code };

    await syncWorkspace(ws!, deps);
    await syncWorkspace(ws!, deps);
    const data = await readTeamData([ws!], db, async (id) => (id === github ? { id: '99', login: 'ronin-app' } : null));

    expect(asked).toEqual([null, 'c1']);
    expect(data.issues.map((i) => [i.id, i.title, i.assignees])).toEqual(
      expect.arrayContaining([
        ['tienda/ENG-1', 'El total, otra vez', ['beto']],
        ['tienda/ENG-2', 'ENG-2', [roninName()]],
      ]),
    );
    // #12 is a change of the model, ronin's; #13, Ana's.
    expect(data.prs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'northwind/shoppingcart#12',
          repo: 'northwind/shoppingcart',
          author: roninName(),
          attempts: 2,
          closes: ['northwind/shoppingcart#3'],
        }),
        expect.objectContaining({ id: 'northwind/shoppingcart#13', author: 'ana', attempts: 0, reviews: [expect.objectContaining({ author: roninName() })] }),
      ]),
    );
    expect(data.releases).toEqual([{ repo: 'northwind/shoppingcart', tag: 'v1', publishedAt: '2026-11-02T00:00:00.000Z', prerelease: false }]);
    expect(await lastSync(ws!, db)).not.toBeNull();
  });
});
