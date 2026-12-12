import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { ExternalWork } from '@platform/integrations/contract/issues.js';
import { adoptTrackerWork } from '../tracker-work.js';
import { linkPr, LinkError, linkedPrEnded, linkedPrMoved, openLinkedPrs, replacePr, unlinkPr } from '../linked-changes.js';

// A pull request that already existed, linked by hand to an issue of JIRA
// (#945), against a real Postgres: the work's change, its link in the
// tracker, unlinked, and what its merge leaves for the tracker. Several on
// the same issue, and one replaced by another (#956).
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
  const states = async () =>
    Object.fromEntries(
      (
        await db
          .selectFrom('changes')
          .innerJoin('external_refs', 'external_refs.entity_id', 'changes.id')
          .select(['external_refs.external_id', 'changes.state'])
          .execute()
      ).map((r) => [r.external_id, r.state]),
    );
  const ended = async (number: number, merged: boolean) => {
    const linked = (await openLinkedPrs(db, REPO)).find((l) => l.pr === number)!;
    return linkedPrEnded(db, REPO, linked, merged);
  };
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

  it('links a second one next to it, but not the same one twice', async () => {
    await linkPr(db, REPO, ref(), pr(212), 'persona');

    await linkPr(db, REPO, ref(), pr(213), 'persona');

    expect((await openLinkedPrs(db, REPO)).map((l) => l.pr).sort()).toEqual([212, 213]);
    await expect(linkPr(db, REPO, ref(), pr(213), 'persona')).rejects.toThrow(LinkError);
  });

  it('advances the issue when the last one open merges, not the first', async () => {
    await linkPr(db, REPO, ref(), pr(212), 'persona');
    await linkPr(db, REPO, ref(), pr(213), 'persona');

    const first = await ended(212, true);
    const last = await ended(213, true);

    expect(first).toBeNull();
    expect(last).not.toBeNull();
    expect((await outbox()).filter((w) => w.operation === 'issues.advance')).toEqual([
      { operation: 'issues.advance', payload: { ref: ref(), pr: `${REPO}#213` } },
    ]);
  });

  it('advances it when the last one open closes without merging after another merged, once', async () => {
    await linkPr(db, REPO, ref(), pr(212), 'persona');
    await linkPr(db, REPO, ref(), pr(213), 'persona');
    await ended(212, true);

    await ended(213, false);
    await linkPr(db, REPO, ref(), pr(214), 'persona');
    await ended(214, false);

    expect((await outbox()).filter((w) => w.operation === 'issues.advance')).toEqual([
      { operation: 'issues.advance', payload: { ref: ref(), pr: `${REPO}#212` } },
    ]);
  });

  it('replaces one: the new one linked, the one before closed and replaced, the issue where it was', async () => {
    await linkPr(db, REPO, ref(), pr(212), 'persona');

    await replacePr(db, REPO, ref(), 212, pr(215), 'persona');

    expect(await states()).toEqual({ [`${REPO}#212`]: 'closed', [`${REPO}#215`]: 'open' });
    expect((await outbox()).map((w) => w.operation)).toEqual(['issues.linkChange', 'issues.linkChange']);
    expect(await db.selectFrom('events').select('payload').where('kind', '=', 'change.replaced').execute()).toEqual([
      { payload: expect.objectContaining({ pr: 212, replacement: 215, by: 'persona' }) },
    ]);
    await expect(replacePr(db, REPO, ref(), 999, pr(216), 'persona')).rejects.toThrow(LinkError);
  });

  it('unlinking the last one open, with another merged, advances the issue', async () => {
    await linkPr(db, REPO, ref(), pr(212), 'persona');
    await linkPr(db, REPO, ref(), pr(213), 'persona');
    await ended(212, true);

    await unlinkPr(db, REPO, ref(), 213, 'persona');

    expect((await outbox()).map((w) => w.operation)).toEqual(['issues.linkChange', 'issues.linkChange', 'issues.unlinkChange', 'issues.advance']);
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

  it('follows its head when someone pushes to it outside ronin (#955), and says when it was already that one', async () => {
    await linkPr(db, REPO, ref(), pr(212), 'persona');
    const [linked] = await openLinkedPrs(db, REPO);

    const moved = await linkedPrMoved(db, linked.changeId, 'def456');
    const again = await linkedPrMoved(db, linked.changeId, 'def456');

    expect(linked.headSha).toBe('abc123');
    expect(moved).toBe(true);
    expect(again).toBe(false);
    expect(await openLinkedPrs(db, REPO)).toEqual([expect.objectContaining({ pr: 212, headSha: 'def456' })]);
  });
});
