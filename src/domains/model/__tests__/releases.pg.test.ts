import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { recordRelease, releasesOfPrs, requestsInRelease, settleRelease } from '../releases.js';

// The releases each PR went out in (#838): `deploys` writes them, the
// portal's requests read them.
describe.skipIf(!TEST_DATABASE_URL)('the releases in the model', () => {
  let db: Db;
  let drop: () => Promise<void>;
  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  const REPO = 'northwind/shoppingcart';
  const AT = '2026-12-05T10:00:00.000Z';

  it('keeps what a release carried and how its deploy ended, once, with an event each time', async () => {
    await recordRelease(db, { repo: REPO, tag: 'v1.0.1', prerelease: false, prs: [3, 4, 3], at: AT });
    await recordRelease(db, { repo: REPO, tag: 'v1.0.1', prerelease: false, prs: [3], at: AT });
    await recordRelease(db, { repo: 'contoso/contoso', tag: 'v1.0.1', prerelease: false, prs: [3], at: AT });

    await settleRelease(db, { repo: REPO, tag: 'v1.0.1', state: 'deployed', endedAt: '2026-12-05T10:20:00.000Z' });
    const releases = await releasesOfPrs(db, REPO, [3, 4, 9]);
    const events = await db.selectFrom('events').select(['source', 'kind']).where('kind', '=', 'release.state').execute();

    expect(releases).toEqual([
      { pr: 3, tag: 'v1.0.1', prerelease: false, state: 'deployed', at: AT, endedAt: '2026-12-05T10:20:00.000Z' },
      { pr: 4, tag: 'v1.0.1', prerelease: false, state: 'deployed', at: AT, endedAt: '2026-12-05T10:20:00.000Z' },
    ]);
    expect(await releasesOfPrs(db, REPO, [])).toEqual([]);
    expect(events).toHaveLength(4);
    expect(events[0]).toEqual({ source: 'deploys', kind: 'release.state' });
  });

  it('finds the requests a release carried: by the PR they keep, and by their work’s changes', async () => {
    const workspace = (
      await db.insertInto('workspaces').values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow()
    ).id;
    const project = (await db.insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).returning('id').executeTakeFirstOrThrow())
      .id;
    const github = (
      await db
        .insertInto('connections')
        .values({ integration: 'github', name: 'GitHub', roles: ['code'], actor_profile: 'service_account', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const request = async (number: number, data: Record<string, unknown>) =>
      (
        await db
          .insertInto('requests')
          .values({
            workspace_id: workspace,
            project_id: project,
            channel: 'portal',
            requester_id: 'u-1',
            title: `P-${number}`,
            state: 'done',
            data: JSON.stringify(data),
            legacy_portal_number: number,
          })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;
    await request(7, { pr: 10 });
    await request(8, { pr: 99 });
    const big = await request(9, {});
    const work = (
      await db
        .insertInto('works')
        .values({ workspace_id: workspace, project_id: project, request_id: big, title: 'Un tablero', origin: 'request', state: 'done', options: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const change = (
      await db
        .insertInto('changes')
        .values({ project_id: project, work_id: work, branch: 'ronin/slice-1', state: 'merged' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db
      .insertInto('external_refs')
      .values({ entity_type: 'change', entity_id: change, connection_id: github, kind: 'change', external_id: `${REPO}#11` })
      .execute();

    await recordRelease(db, { repo: REPO, tag: 'v2.0.0', prerelease: false, prs: [10, 11, 12], at: AT });

    expect(await requestsInRelease(db, REPO, 'v2.0.0')).toEqual([7, 9]);
    expect(await requestsInRelease(db, REPO, 'v9')).toEqual([]);
  });
});
