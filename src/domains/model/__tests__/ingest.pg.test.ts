import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { WorkState } from '@platform/db/schema.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import type { WorkReflection } from '@platform/integrations/contract/issues.js';
import { FakeIssues } from '@platform/integrations/fakes/issues.js';
import { openBlock } from '@domains/model/work/blocks.js';
import { reflectWork } from '../reflect.js';
import { LinearClient } from '@platform/integrations/linear/client.js';
import { LinearIssues } from '@platform/integrations/linear/issues.js';
import { LinearSimulator } from '@platform/integrations/linear/simulator.js';
import {
  applyTracked,
  closedOutsideIssues,
  delegatedIssues,
  finishClosedOutside,
  ingestTracker,
  issuesConnectionsOf,
  workingIssues,
  workingWorks,
} from '../ingest.js';

// What a person does in the tracker, read back into the model (#501, §8
// step 3), against a real Postgres and the fake tracker.
describe.skipIf(!TEST_DATABASE_URL)('the ingest of what changed outside', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let conn: string;
  let project: string;
  let tracker: FakeIssues;
  const REPO = 'contoso/contoso';

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of [
      'outbox',
      'sync_cursors',
      'events',
      'blocks',
      'external_refs',
      'tasks',
      'changes',
      'works',
      'projects',
      'workspaces',
      'connections',
    ] as const) {
      await db.deleteFrom(table).execute();
    }

    conn = (
      await db
        .insertInto('connections')
        .values({ integration: 'github', name: 'GitHub', roles: ['issues', 'code'], actor_profile: 'service_account', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const workspace = (
      await db.insertInto('workspaces').values({ slug: 'tienda', name: 'Tienda', issues_scope: '{}' }).returning('id').executeTakeFirstOrThrow()
    ).id;
    project = (await db.insertInto('projects').values({ workspace_id: workspace, repo: REPO, config: '{}' }).returning('id').executeTakeFirstOrThrow()).id;
    tracker = new FakeIssues({ connectionId: conn, capabilities: { tasks: 'checklist', customStates: false } });
  });

  // A work in the model, its issue in the tracker, and the reflection that went out last.
  async function addWork(state: WorkState, sent: WorkReflection | null = { state, blocked: false }): Promise<{ id: string; ref: ExternalRef }> {
    const ref = tracker.world.createWork({ title: 'El total' });
    if (sent) await tracker.reflectState(ref, sent);

    const { id } = await db
      .insertInto('works')
      .values({
        workspace_id: (await db.selectFrom('workspaces').select('id').executeTakeFirstOrThrow()).id,
        project_id: project,
        title: 'El total',
        origin: 'assigned',
        state,
        options: '{}',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db.insertInto('external_refs').values({ entity_type: 'work', entity_id: id, connection_id: conn, kind: 'work', external_id: ref.id }).execute();
    if (sent) await queueReflection(id, ref, sent, 'done');

    return { id, ref };
  }

  async function queueReflection(work: string, ref: ExternalRef, reflection: WorkReflection, state: 'pending' | 'done') {
    await db
      .insertInto('outbox')
      .values({
        connection_id: conn,
        operation: 'issues.reflectState',
        payload: JSON.stringify({ ref, reflection }),
        idempotency_key: `reflect:${work}:${Math.random()}`,
        on_behalf_of_user_id: null,
        acting_as: 'service_account',
        state,
        entity_type: 'work',
        entity_id: work,
      })
      .execute();
  }

  const ingest = () => ingestTracker({ db, repo: REPO, issues: tracker });
  const openBlocks = async (work: string) =>
    (await db.selectFrom('blocks').select('reason').where('entity_id', '=', work).where('resolved_at', 'is', null).execute()).map((b) => b.reason);
  const pendingReflections = async (work: string) =>
    (await db.selectFrom('outbox').select('payload').where('entity_id', '=', work).where('state', '=', 'pending').execute()).map(
      (r) => (r.payload as { reflection: WorkReflection }).reflection,
    );

  it('a person taking the block off in the tracker unblocks the work, and its reflection puts the state back', async () => {
    const { id, ref } = await addWork('in_progress', { state: 'in_progress', blocked: true });
    await openBlock(db, { source: 'tick' }, { on: { type: 'work', id }, reason: 'labeled', detail: 'Los checks fallan', unblock: {} });
    tracker.world.setBlocked(ref, false);

    const summary = await ingest();

    expect(summary.applied).toBe(1);
    expect(await openBlocks(id)).toEqual([]);
    expect(await pendingReflections(id)).toEqual([{ state: 'in_progress', blocked: false }]);
  });

  it('a person putting the block in the tracker blocks the work', async () => {
    const { id, ref } = await addWork('in_progress');
    tracker.world.setBlocked(ref, true);

    await ingest();

    expect(await openBlocks(id)).toEqual(['labeled']);
    expect(await workingIssues(db, REPO)).toEqual(new Set());
  });

  it("with a tracker that doesn't show a block (GitHub Issues, #970), a block stays as the model has it", async () => {
    tracker = new FakeIssues({ connectionId: conn, capabilities: { tasks: 'checklist', customStates: false }, blocks: false });
    const { id, ref } = await addWork('in_progress', { state: 'in_progress', blocked: true });
    await openBlock(db, { source: 'tick' }, { on: { type: 'work', id }, reason: 'labeled', detail: 'Los checks fallan', unblock: {} });
    tracker.world.edit(ref, { title: 'El total, otra vez' });

    await ingest();

    expect(await openBlocks(id)).toEqual(['labeled']);
    expect(await pendingReflections(id)).toEqual([]);
  });

  it('what ronin reflected comes back without changing anything', async () => {
    const { id } = await addWork('in_progress', { state: 'in_progress', blocked: true });
    await openBlock(db, { source: 'tick' }, { on: { type: 'work', id }, reason: 'labeled', detail: null, unblock: {} });

    const summary = await ingest();

    expect(summary).toEqual({ read: 1, applied: 0 });
    expect(await openBlocks(id)).toEqual(['labeled']);
  });

  it("leaves a person's change to the reflection still waiting to go out: ronin's wins", async () => {
    const { id, ref } = await addWork('in_progress');
    await openBlock(db, { source: 'tick' }, { on: { type: 'work', id }, reason: 'labeled', detail: null, unblock: {} });
    await queueReflection(id, ref, { state: 'in_progress', blocked: true }, 'pending');
    tracker.world.setBlocked(ref, false);

    const summary = await ingest();

    expect(summary.applied).toBe(0);
    expect(await openBlocks(id)).toEqual(['labeled']);
  });

  it('takes the title a person gave it, also while a reflection waits, and keeps whether its slices go stacked (#838, #970)', async () => {
    const { id, ref } = await addWork('in_progress');
    await db
      .updateTable('works')
      .set({ options: JSON.stringify({ stackPrs: true }) })
      .where('id', '=', id)
      .execute();
    await queueReflection(id, ref, { state: 'in_progress', blocked: false }, 'pending');
    tracker.world.edit(ref, { title: 'El total, en negrita' });

    const first = await ingest();
    const again = await ingest();
    const work = await db.selectFrom('works').select(['title', 'options']).where('id', '=', id).executeTakeFirstOrThrow();

    expect(first.applied).toBe(1);
    expect(again.applied).toBe(0);
    expect(work).toEqual({ title: 'El total, en negrita', options: { stackPrs: true } });
  });

  it('closed outside, the work stops waiting for its PR and then ends as it was closed', async () => {
    const { id, ref } = await addWork('in_review');
    tracker.world.close(ref, 'not_planned');

    await ingest();
    const waiting = { blocks: await openBlocks(id), closed: await closedOutsideIssues(db, REPO), working: await workingIssues(db, REPO) };
    // The tick finishes it by its issue in the tracker (#501, B6a).
    const finished = await finishClosedOutside(db, REPO, ref);

    expect(waiting).toEqual({
      blocks: ['closed_outside'],
      closed: [expect.objectContaining({ workId: id, ref: { connectionId: ref.connectionId, kind: 'work', id: ref.id } })],
      working: new Set(),
    });
    expect(finished).toBe(true);
    expect((await db.selectFrom('works').select('state').where('id', '=', id).executeTakeFirstOrThrow()).state).toBe('discarded');
    expect(await openBlocks(id)).toEqual([]);
    expect(await pendingReflections(id)).toEqual([{ state: 'discarded', blocked: false }]);
  });

  // B6d: in the sandbox, a Linear issue canceled a second after it was
  // delegated was opened again by ronin's first reflection, still waiting.
  it("a close wins over ronin's reflection waiting to go out, and nothing opens it again", async () => {
    const { id, ref } = await addWork('in_progress');
    await queueReflection(id, ref, { state: 'in_progress', blocked: true }, 'pending');
    tracker.world.close(ref, 'not_planned');

    await ingest();
    const reflectedAfter = await reflectWork(db, { id, connectionId: conn, externalId: ref.id });

    expect(await openBlocks(id)).toEqual(['closed_outside']);
    expect(await pendingReflections(id)).toEqual([]);
    expect(reflectedAfter).toBe(false);
  });

  // #970: on GitHub Issues, a person closed an issue seconds after it was
  // delegated; ronin's ready reflection went out before the read of the
  // close, and reopened it, and a fix-issue started.
  it('a reflection that goes out after a person closed the issue, before the model read the close, leaves it closed, and the work ends', async () => {
    const { id, ref } = await addWork('ready', null);
    await queueReflection(id, ref, { state: 'ready', blocked: false }, 'pending');
    tracker.world.close(ref, 'completed');

    // The outbox sends it before the next read of what changed.
    await tracker.reflectState(ref, { state: 'ready', blocked: false });
    await db.updateTable('outbox').set({ state: 'done' }).where('entity_id', '=', id).execute();
    await ingest();
    const finished = await finishClosedOutside(db, REPO, ref);

    expect(await tracker.get(ref)).toMatchObject({ status: 'closed', closedReason: 'completed' });
    expect(finished).toBe(true);
    expect((await db.selectFrom('works').select('state').where('id', '=', id).executeTakeFirstOrThrow()).state).toBe('discarded');
    expect(await workingIssues(db, REPO)).toEqual(new Set());
  });

  it('a work closed outside ends without its blocks, so the tracker shows it closed and not blocked', async () => {
    const { id, ref } = await addWork('in_progress');
    await openBlock(db, { source: 'tick' }, { on: { type: 'work', id }, reason: 'labeled', detail: 'Pregunta', unblock: {} });
    tracker.world.close(ref, 'not_planned');
    await ingest();

    await finishClosedOutside(db, REPO, ref);

    expect(await openBlocks(id)).toEqual([]);
    expect((await pendingReflections(id)).at(-1)).toEqual({ state: 'discarded', blocked: false });
  });

  it('a delegated work closed outside before it started ends discarded, also when closed as done', async () => {
    const { id, ref } = await addWork('ready');
    tracker.world.close(ref, 'completed');

    await ingest();
    const finished = await finishClosedOutside(db, REPO, ref);

    expect(finished).toBe(true);
    expect((await db.selectFrom('works').select('state').where('id', '=', id).executeTakeFirstOrThrow()).state).toBe('discarded');
  });

  it("a work never delegated (a team's request) closed outside ends right away, as it was closed (#838)", async () => {
    const done = await addWork('new', null);
    const declined = await addWork('new', null);
    tracker.world.close(done.ref, 'completed');
    tracker.world.close(declined.ref, 'not_planned');

    await ingest();

    const state = async (id: string) => (await db.selectFrom('works').select('state').where('id', '=', id).executeTakeFirstOrThrow()).state;
    expect([await state(done.id), await state(declined.id)]).toEqual(['done', 'discarded']);
    expect(await openBlocks(done.id)).toEqual([]);
  });

  it('reopened before it ended, the work goes on', async () => {
    const { id, ref } = await addWork('in_progress');
    tracker.world.close(ref);
    await ingest();

    tracker.world.move(ref, 'open');
    await ingest();

    expect(await openBlocks(id)).toEqual([]);
  });

  it('takes the works in progress or in review, unless a block other than the quota or a missing responsible stops them', async () => {
    const working = await addWork('in_progress');
    const quota = await addWork('in_review');
    const blocked = await addWork('in_progress');
    await addWork('ready');
    await openBlock(db, { source: 'tick' }, { on: { type: 'work', id: quota.id }, reason: 'quota_exhausted', detail: null, unblock: {} });
    await openBlock(db, { source: 'import' }, { on: { type: 'work', id: quota.id }, reason: 'missing_responsible', detail: null, unblock: {} });
    await openBlock(db, { source: 'outbox' }, { on: { type: 'work', id: blocked.id }, reason: 'write_failed', detail: null, unblock: {} });

    const taken = await workingIssues(db, REPO);

    expect(taken).toEqual(new Set([working.id, quota.id]));
  });

  // #501, plan B, B2b: what the tick works with comes from the work, not from the labels.
  it('gives each work in progress with its issue, title, origin and attempts, the one of another tracker by its key (#501, B6a)', async () => {
    const github = await addWork('in_progress');
    await db.updateTable('works').set({ title: 'El total', body: 'Que sume el IVA', attempts: 2 }).where('id', '=', github.id).execute();
    await db
      .updateTable('external_refs')
      .set({ external_id: `${REPO}#12` })
      .where('entity_id', '=', github.id)
      .execute();
    const linear = await addWork('in_progress');
    await db.updateTable('works').set({ key: 'ENG-5' }).where('id', '=', linear.id).execute();
    await db.updateTable('external_refs').set({ external_id: 'b6a0e5d2-uuid' }).where('entity_id', '=', linear.id).execute();
    const jira = await addWork('in_progress');
    await db.updateTable('works').set({ key: 'APP-12' }).where('id', '=', jira.id).execute();
    await db.updateTable('external_refs').set({ external_id: '249363' }).where('entity_id', '=', jira.id).execute();

    const works = await workingWorks(db, REPO);

    expect(works).toEqual([
      expect.objectContaining({
        workId: github.id,
        number: 12,
        key: `${REPO}#12`,
        connectionId: conn,
        title: 'El total',
        body: 'Que sume el IVA',
        origin: 'assigned',
        options: {},
        attempts: 2,
      }),
      expect.objectContaining({ workId: linear.id, number: null, key: 'ENG-5', ref: { connectionId: conn, kind: 'work', id: 'b6a0e5d2-uuid' } }),
      expect.objectContaining({ workId: jira.id, number: null, key: 'APP-12', ref: { connectionId: conn, kind: 'work', id: '249363' } }),
    ]);
  });

  it('gives the blocked works in progress too when asked, for a merge that finishes one (#773)', async () => {
    const free = await addWork('in_progress');
    const blocked = await addWork('in_progress');
    await openBlock(db, { source: 'tick' }, { on: { type: 'work', id: blocked.id }, reason: 'closed_outside', detail: null, unblock: {} });

    const unblockedOnly = await workingWorks(db, REPO);
    const all = await workingWorks(db, REPO, { blocked: true });

    expect(unblockedOnly.map((w) => w.workId)).toEqual([free.id]);
    expect(all.map((w) => w.workId).sort()).toEqual([free.id, blocked.id].sort());
  });

  it("gives the delegated works not started yet, oldest first, unless a block stops them (#503), and never a spec's tracking issue", async () => {
    const first = await addWork('ready');
    const github = await addWork('ready');
    await db
      .updateTable('works')
      .set({ key: `${REPO}#12` })
      .where('id', '=', github.id)
      .execute();
    await db
      .updateTable('external_refs')
      .set({ external_id: `${REPO}#12` })
      .where('entity_id', '=', github.id)
      .execute();
    const jira = await addWork('ready');
    await db.updateTable('works').set({ key: 'APP-12' }).where('id', '=', jira.id).execute();
    await db.updateTable('external_refs').set({ external_id: '249363' }).where('entity_id', '=', jira.id).execute();
    const stopped = await addWork('ready');
    const spec = await addWork('ready');
    await db.updateTable('works').set({ origin: 'spec' }).where('id', '=', spec.id).execute();
    await addWork('in_progress');
    await openBlock(db, { source: 'tick' }, { on: { type: 'work', id: stopped.id }, reason: 'labeled', detail: null, unblock: {} });

    const delegated = await delegatedIssues(db, REPO);

    expect(delegated).toEqual([
      expect.objectContaining({ workId: first.id, number: null, ref: expect.objectContaining({ id: first.ref.id }), title: 'El total' }),
      expect.objectContaining({ workId: github.id, number: 12, key: `${REPO}#12` }),
      expect.objectContaining({ workId: jira.id, number: null, key: 'APP-12', ref: expect.objectContaining({ id: '249363' }) }),
    ]);
  });

  // #501, B6c: Linear, once chosen; and a work still open from the tracker before.
  it("reads the workspace's issues connection and the one of a work still open", async () => {
    const linear = (
      await db
        .insertInto('connections')
        .values({ integration: 'linear', name: 'Linear', roles: ['issues'], actor_profile: 'personal', credential_kind: 'api_key', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await addWork('in_progress');
    await db.updateTable('workspaces').set({ issues_connection_id: linear }).execute();

    expect(await issuesConnectionsOf(db, REPO)).toEqual([linear, conn]);
  });

  it('a Linear issue canceled in Linear finishes its work as discarded, as one closed outside', async () => {
    const sim = new LinearSimulator();
    const team = sim.addTeam('ENG');
    const issue = sim.createIssue(team, { title: 'El total' });
    const linear = (
      await db
        .insertInto('connections')
        .values({ integration: 'linear', name: 'Linear', roles: ['issues'], actor_profile: 'personal', credential_kind: 'api_key', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    const issues = new LinearIssues({ connectionId: linear, client: new LinearClient(sim.transport), profile: 'personal', identity: null, teamId: team });
    const ref = { connectionId: linear, kind: 'work' as const, id: issue.id };
    await issues.reflectState(ref, { state: 'in_progress', blocked: false });
    const { id } = await db
      .insertInto('works')
      .values({
        workspace_id: (await db.selectFrom('workspaces').select('id').executeTakeFirstOrThrow()).id,
        project_id: project,
        key: 'ENG-1',
        title: 'El total',
        origin: 'assigned',
        state: 'in_progress',
        options: '{}',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db.insertInto('external_refs').values({ entity_type: 'work', entity_id: id, connection_id: linear, kind: 'work', external_id: issue.id }).execute();
    await queueReflection(id, ref, { state: 'in_progress', blocked: false }, 'done');
    await ingestTracker({ db, repo: REPO, issues });
    const canceled = sim.teams.get(team)!.states.find((s) => s.type === 'canceled')!;
    sim.editIssue(issue.id, { stateId: canceled.id });

    await ingestTracker({ db, repo: REPO, issues });
    const closed = await closedOutsideIssues(db, REPO);
    const finished = await finishClosedOutside(db, REPO, ref);

    expect(closed).toEqual([expect.objectContaining({ workId: id, number: null, key: 'ENG-1' })]);
    expect(finished).toBe(true);
    expect((await db.selectFrom('works').select('state').where('id', '=', id).executeTakeFirstOrThrow()).state).toBe('discarded');
  });

  // A work whose PR's merge closed its issue stayed in review: the read of
  // what changed went past the close. The tick reads it, and notes it.
  it('notes a close the read of what changed missed, from the issue as the tick reads it', async () => {
    const { id, ref } = await addWork('in_review');
    await ingest();
    tracker.world.close(ref);

    const noted = await applyTracked(db, REPO, await tracker.get(ref));

    expect(noted).toBe(true);
    expect(await openBlocks(id)).toEqual(['closed_outside']);
  });

  it('keeps its cursor: a second read with nothing new reads nothing', async () => {
    const { ref } = await addWork('in_progress');
    tracker.world.setBlocked(ref, true);
    await ingest();

    const again = await ingest();

    expect(again).toEqual({ read: 0, applied: 0 });
  });
});
