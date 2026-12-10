import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { ExternalWork } from '@platform/integrations/contract/issues.js';
import { adoptTrackerWork } from '../tracker-work.js';
import { linkPr, LinkError, linkedPrEnded, openLinkedPrs, unlinkPr } from '../linked-changes.js';

// A pull request that already existed, linked by hand to an issue of JIRA
// (#945), against a real Postgres: the work's change, its link in the
// tracker, unlinked, and what its merge leaves for the tracker.
describe.skipIf(!TEST_DATABASE_URL)('linked pull requests', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let jira: string;
  const REPO = 'northwind/shoppingcart';
  const ref = () => ({ connectionId: jira, kind: 'work' as const, id: '10042' });
  const pr = (number: number) => ({
    number,
    url: `https://github.com/${REPO}/pull/${number}`,
    title: 'Aplica el descuento por volumen al total',
    branch: 'fix/descuento-volumen',
    draft: false,
    headSha: 'abc123',
  });
  const outbox = () => db.selectFrom('outbox').select(['operation', 'payload']).orderBy('created_at').orderBy('id').execute();

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of ['outbox', 'events', 'external_refs', 'tasks', 'changes', 'works', 'projects', 'workspaces', 'connections'] as const)
      await db.deleteFrom(table).execute();
    jira = (
      await db
        .insertInto('connections')
        .values({ integration: 'jira', name: 'Jira', roles: ['issues'], actor_profile: 'personal', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const code = (
      await db
        .insertInto('connections')
        .values({ integration: 'github', name: 'Código', roles: ['code'], actor_profile: 'personal', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const workspace = (
      await db
        .insertInto('workspaces')
        .values({ slug: 'default', name: 'Tienda', issues_connection_id: jira, code_connection_id: code, issues_scope: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db.insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).execute();
    const ext = { ref: ref(), key: 'APP-123', title: 'El total no aplica el descuento', body: '', url: 'https://northwind.atlassian.net/browse/APP-123' };
    await adoptTrackerWork(db, REPO, ext as ExternalWork, 'persona');
  });

  it('makes it the change of the work, still undelegated, and sends its link to the tracker', async () => {
    await linkPr(db, REPO, ref(), pr(212), 'persona');

    const change = await db
      .selectFrom('changes')
      .innerJoin('works', 'works.id', 'changes.work_id')
      .select(['changes.state', 'changes.linked_by', 'works.state as work'])
      .executeTakeFirstOrThrow();
    expect(change).toEqual({ state: 'open', linked_by: 'persona', work: 'new' });
    expect(await outbox()).toEqual([
      {
        operation: 'issues.linkChange',
        payload: { ref: ref(), url: `https://github.com/${REPO}/pull/212`, title: 'Aplica el descuento por volumen al total' },
      },
    ]);
    expect(await openLinkedPrs(db, REPO)).toEqual([expect.objectContaining({ pr: 212 })]);
  });

  it('refuses a second one while it has one', async () => {
    await linkPr(db, REPO, ref(), pr(212), 'persona');

    await expect(linkPr(db, REPO, ref(), pr(213), 'persona')).rejects.toThrow(LinkError);
  });

  it("unlinks it: the change is no work's, and its link leaves the tracker", async () => {
    await linkPr(db, REPO, ref(), pr(212), 'persona');

    await unlinkPr(db, REPO, ref(), 212, 'persona');

    expect(await db.selectFrom('changes').select(['work_id', 'linked_by']).executeTakeFirstOrThrow()).toEqual({ work_id: null, linked_by: null });
    expect((await outbox()).map((w) => w.operation)).toEqual(['issues.linkChange', 'issues.unlinkChange']);
    expect(await openLinkedPrs(db, REPO)).toEqual([]);
    // Linked again, the same change comes back.
    await linkPr(db, REPO, ref(), pr(212), 'persona');
    expect(await db.selectFrom('changes').select('linked_by').execute()).toEqual([{ linked_by: 'persona' }]);
  });

  it('merged, moves the change and asks the tracker to advance its issue; closed, only closes it', async () => {
    await linkPr(db, REPO, ref(), pr(212), 'persona');
    const [linked] = await openLinkedPrs(db, REPO);

    const work = await linkedPrEnded(db, REPO, linked, true);

    expect(work).toBe(linked.workId);
    expect((await db.selectFrom('changes').select('state').executeTakeFirstOrThrow()).state).toBe('merged');
    expect((await outbox()).at(-1)).toEqual({ operation: 'issues.advance', payload: { ref: ref(), pr: `${REPO}#212` } });
    expect(await openLinkedPrs(db, REPO)).toEqual([]);
  });

  it('closed without merging, leaves the issue where it is', async () => {
    await linkPr(db, REPO, ref(), pr(212), 'persona');
    const [linked] = await openLinkedPrs(db, REPO);

    const work = await linkedPrEnded(db, REPO, linked, false);

    expect(work).toBeNull();
    expect((await db.selectFrom('changes').select('state').executeTakeFirstOrThrow()).state).toBe('closed');
    expect((await outbox()).map((w) => w.operation)).toEqual(['issues.linkChange']);
  });
});
