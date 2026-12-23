import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import { FakeCode } from '@platform/integrations/fakes/code.js';
import type { RunState } from '@platform/agents/run-record.js';
import type { Action, Counters, PlannerDeps } from '../types.js';
import { planWork } from '../planner.js';
import { TABLERO_MENTION_KINDS } from '@platform/commands/mentions.js';
import { createCommand, finishCommand, waitingCommands } from '@platform/commands/store.js';
import {
  describeStaged,
  markStagedPresentation,
  markStagedReview,
  restage,
  stageChange,
  stageCommit,
  stagedById,
  stagedOf,
  stageForPr,
  stageOnPr,
} from '@domains/model/staged.js';

// stageForPr reads the database and the repo as the run has them.
const held = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('@platform/db/db.js', async (importOriginal) => ({ ...(await importOriginal<object>()), getDb: () => held.db }));
vi.mock('@platform/agents/repo-context.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  activeRepo: () => ({ productRepo: 'contoso/contoso' }),
}));

// The planner against a real Postgres and the fake code host: what it reads
// of a work and what it decides from it.
describe.skipIf(!TEST_DATABASE_URL)('the planner', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let conn: string;
  let project: string;
  let work: string;
  let code: FakeCode;
  let counters: Counters;
  let failures: number[];
  let specAsked: number;
  const REPO = 'contoso/contoso';
  const ana = { id: '7', login: 'ana' };

  beforeAll(async () => {
    ({ db, drop } = await testDb());
    held.db = db;
  });
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of [
      'events',
      'blocks',
      'commands',
      'external_refs',
      'staged_changes',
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
    work = (
      await db
        .insertInto('works')
        .values({ workspace_id: workspace, project_id: project, title: 'El total', origin: 'assigned', state: 'in_progress', options: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db
      .insertInto('external_refs')
      .values({ entity_type: 'work', entity_id: work, connection_id: conn, kind: 'work', external_id: `${REPO}#12` })
      .execute();

    code = new FakeCode({ connectionId: conn });
    code.world.push({ repo: REPO }, 'main');
    counters = { checksPendingCounts: {}, failureSignatures: {}, internalReviewedSha: {}, internalReviewFailed: {}, internalReviewSeeded: true };
    failures = [];
    specAsked = 0;
  });

  const deps = (over: Partial<PlannerDeps> = {}): PlannerDeps => ({
    db,
    repo: REPO,
    rootBranch: 'main',
    code: async () => code,
    counters: async () => counters,
    hasSpec: async () => {
      specAsked++;
      return false;
    },
    planRun: async () => null,
    quota: async () => true,
    limits: { e2eRetries: 2, e2eHard: 5, checksPending: 30, retarget: 3 },
    failure: async (pr) => {
      failures.push(pr);
      return { outOfMinutes: false, signature: 'abc', seen: 0 };
    },
    ...over,
  });

  async function addTask(position: number, state: 'pending' | 'in_review' | 'merged', changeId: string | null = null): Promise<void> {
    await db
      .insertInto('tasks')
      .values({ work_id: work, position, title: `Slice ${position}`, state, change_id: changeId })
      .execute();
  }

  // A slice's PR in the fake host, and its change in the model.
  async function addChange(slice: number, attempts = 0): Promise<{ ref: ExternalRef; id: string; head: string }> {
    const branch = `ronin/12/slice-${slice}`;
    const head = code.world.push({ repo: REPO }, branch);
    const ref = await code.openChange({ project: { repo: REPO }, branch, base: 'main', title: `Slice ${slice}`, body: '' });
    const { id } = await db
      .insertInto('changes')
      .values({ project_id: project, work_id: work, branch, state: 'open', attempts })
      .returning('id')
      .executeTakeFirstOrThrow();
    await db.insertInto('external_refs').values({ entity_type: 'change', entity_id: id, connection_id: conn, kind: 'change', external_id: ref.id }).execute();

    return { ref, id, head };
  }

  it("reads the work's tasks, its open change from the code host and ronin's counters, and decides", async () => {
    const { ref, id } = await addChange(1, 1);
    await addTask(1, 'in_review', id);
    await addTask(2, 'pending');
    code.world.setCheck(ref, 'ci', 'pending');
    counters.checksPendingCounts[ref.id.split('#')[1]!] = 4;

    const planned = await planWork(deps(), 12);

    expect(planned?.workId).toBe(work);
    expect(planned?.snapshot.tasks).toEqual([
      { position: 1, state: 'in_review', changeState: 'open' },
      { position: 2, state: 'pending', changeState: null },
    ]);
    expect(planned?.snapshot.changes).toEqual([expect.objectContaining({ key: ref.id, position: 1, checks: 'pending', attempts: 1, checksPendingCount: 4 })]);
    expect(planned?.actions).toEqual([{ kind: 'wait', reason: 'checks_running', change: ref.id, count: 'checks_pending' }]);
  });

  it('keeps what a run staged, its pull request once asked for, and reviews it, with quota, before starting the next task (#1220)', async () => {
    // Arrange
    await addTask(1, 'pending');
    await addTask(2, 'pending');
    const refused = await stageChange(db, REPO, 12, 0, { title: 'Parte 1', body: 'Cuerpo' });
    await stageCommit(db, REPO, 12, 0, { sha: 'a1', branch: 'ronin/12/slice-1', base: 'main', lease: null, closes: false });
    await stageCommit(db, REPO, 12, 0, { sha: 'b2', branch: 'ronin/12/slice-1', base: 'main', lease: null, closes: false });
    const asked = await stageChange(db, REPO, 12, 0, { title: 'Parte 1', body: 'Cuerpo' });

    // Act
    const planned = await planWork(deps({ quota: async () => false }), 12);

    // Assert
    expect([refused, asked]).toEqual([false, true]);
    expect(await stagedOf(db, work)).toEqual([expect.objectContaining({ position: 1, sha: 'b2', title: 'Parte 1', body: 'Cuerpo', lease: null })]);
    expect(planned?.snapshot.tasks.map((t) => t.staged ?? null)).toEqual(['review', null]);
    expect(planned?.actions).toEqual([{ kind: 'wait', reason: 'quota' }]);
  });

  it("keeps what the review's fixes leave on a staged change, and publishes it once reviewed and presented, without quota (#1220)", async () => {
    // Arrange
    await addTask(1, 'pending');
    await stageCommit(db, REPO, 12, 0, { sha: 'a1', branch: 'ronin/12/slice-1', base: 'main', lease: 'r0', closes: false });
    await stageChange(db, REPO, 12, 0, { title: 'Parte 1', body: 'Cuerpo' });
    const [{ taskId }] = await stagedOf(db, work);
    await restage(db, taskId, 'b2');
    await describeStaged(db, taskId, { body: 'Cuerpo\n\n## Preguntas' });
    await markStagedReview(db, taskId, { sha: 'b2', failed: false, note: '1 hallazgo atendido' });
    const reviewed = await planWork(deps(), 12);
    await markStagedPresentation(db, taskId, { data: { summary: ['Suma el IVA'] } });

    // Act
    const planned = await planWork(deps({ quota: async () => false }), 12);

    // Assert
    expect(await stagedById(db, taskId)).toMatchObject({
      sha: 'b2',
      lease: 'r0',
      title: 'Parte 1',
      body: 'Cuerpo\n\n## Preguntas',
      review: { sha: 'b2', failed: false, note: '1 hallazgo atendido' },
      presentation: { data: { summary: ['Suma el IVA'] } },
    });
    // Reviewed, its presentation is still to be made, with quota.
    expect(reviewed?.snapshot.tasks.map((t) => t.staged)).toEqual(['review']);
    expect(planned?.snapshot.tasks.map((t) => t.staged)).toEqual(['publish']);
    expect(planned?.actions).toEqual([{ kind: 'publish' }]);
  });

  it('keeps a commit for a published pull request by its task, reviews it before anything else, and publishes it without a presentation (#1256)', async () => {
    // Arrange
    const { ref, id } = await addChange(1);
    await addTask(1, 'in_review', id);
    const pr = Number(ref.id.split('#')[1]);
    const unknown = await stageOnPr(db, REPO, 999, { sha: 'x1', branch: 'otra', base: 'main', lease: 'x0' });
    await stageOnPr(db, REPO, pr, { sha: 'a1', branch: 'ronin/12/slice-1', base: 'main', lease: 'h0' });
    await stageOnPr(db, REPO, pr, { sha: 'b2', branch: 'ronin/12/slice-1', base: 'main', lease: 'a1' });
    const due = await planWork(deps({ quota: async () => true }), 12);
    const [{ taskId }] = await stagedOf(db, work);
    await markStagedReview(db, taskId, { sha: 'b2', failed: false, note: 'Sin hallazgos para atender', resolved: ['k1'] });

    // Act
    const planned = await planWork(deps({ quota: async () => false }), 12);

    // Assert
    expect(unknown).toBe(false);
    expect(await stagedById(db, taskId)).toMatchObject({ sha: 'b2', lease: 'h0', title: null, prNumber: pr, review: { sha: 'b2', resolved: ['k1'] } });
    expect(due?.snapshot.tasks.map((t) => t.staged)).toEqual(['review']);
    expect(planned?.snapshot.tasks.map((t) => t.staged)).toEqual(['publish']);
    expect(planned?.actions).toEqual([{ kind: 'publish' }]);
  });

  it('holds what a run answers on its published pull request with the commit, and sends it at the end if there was none (#1256)', async () => {
    // Arrange
    const { ref, id } = await addChange(1);
    await addTask(1, 'in_review', id);
    const pr = Number(ref.id.split('#')[1]);
    const { command } = await createCommand(db, { repo: REPO, number: pr, kind: 'adjust', args: { text: 'Otro texto' }, requestedBy: 'ana' });
    const answer = (body: string) => ({
      action: { name: 'pr.reply' as const, input: { commentId: Number(command.id), body } },
      prNumber: pr,
      triggers: [{ id: Number(command.id), kind: 'command' as const }],
    });
    const withCommit = (await stageForPr(pr, 'main'))!;
    const without = (await stageForPr(pr, 'main'))!;

    // Act
    await withCommit.hold!(answer('Antes del commit'));
    await withCommit.commit({ sha: 'a1', branch: 'ronin/12/slice-1', lease: 'h0' });
    await withCommit.hold!(answer('Después del commit'));
    await withCommit.finish!();
    await without.hold!(answer('Sin commit'));
    await without.finish!();

    // Assert
    const [staged] = await stagedOf(db, work);
    expect(staged?.held?.map((h) => (h.action.input as { body: string }).body)).toEqual(['Antes del commit', 'Después del commit']);
    const sent = await db.selectFrom('commands').select('messages').where('id', '=', command.id).executeTakeFirstOrThrow();
    expect((sent.messages as Array<{ text: string }>).map((m) => m.text)).toEqual(['Sin commit']);
  });

  it('reads the pause a person put on the work, and starts nothing of it (#973)', async () => {
    // Arrange
    await addTask(1, 'pending');
    const paused = { by: 'persona', at: '2026-12-13T10:00:00.000Z' };
    await db
      .updateTable('works')
      .set({ options: JSON.stringify({ paused }) })
      .where('id', '=', work)
      .execute();

    // Act
    const planned = await planWork(deps(), 12);

    // Assert
    expect(planned?.snapshot.paused).toBe(true);
    expect(planned?.actions).toEqual([{ kind: 'wait', reason: 'paused' }]);
  });

  it('takes the branch the work was delegated on as its root while it has not landed (#1040)', async () => {
    // Arrange
    code.world.push({ repo: REPO }, 'ronin/app-123-total');
    const { ref, id } = await addChange(1);
    await code.updateChange(ref, { base: 'ronin/app-123-total' });
    await addTask(1, 'in_review', id);
    code.world.setCheck(ref, 'ci', 'pending');
    await db
      .updateTable('works')
      .set({ options: JSON.stringify({ base: { branch: 'ronin/app-123-total' } }) })
      .where('id', '=', work)
      .execute();

    // Act
    const planned = await planWork(deps(), 12);

    // Assert
    expect(planned?.snapshot.rootBranch).toBe('ronin/app-123-total');
    expect(planned?.actions).toEqual([{ kind: 'wait', reason: 'checks_running', change: ref.id, count: 'checks_pending' }]);
  });

  it("doesn't wait for checks in a repo that runs no CI: the internal review comes next, not a block", async () => {
    const { ref, id } = await addChange(1);
    await addTask(1, 'in_review', id);
    code.world.withoutCi({ repo: REPO });
    counters.checksPendingCounts[ref.id.split('#')[1]!] = 100;

    const planned = await planWork(deps(), 12);

    expect(planned?.snapshot.changes).toEqual([expect.objectContaining({ key: ref.id, checks: 'passing' })]);
    expect(planned?.actions).toEqual([{ kind: 'internal_review', change: ref.id }]);
  });

  // A review asking for changes waits for a request from the tablero (#836):
  // the planner doesn't fix it on its own, on the head or after a push.
  it('waits for a request on a review asking for changes, before and after a push', async () => {
    const { ref, id } = await addChange(1);
    await addTask(1, 'in_review', id);
    code.world.requireApprovals({ repo: REPO }, 'main', 1);
    code.world.setCheck(ref, 'ci', 'success');
    code.world.requestChanges(ref, ana, 'Falta el test');
    const onHead = await planWork(deps(), 12);
    code.world.push({ repo: REPO }, 'ronin/12/slice-1');
    code.world.setCheck(ref, 'ci', 'success');

    const pushed = await planWork(deps(), 12);

    expect(onHead?.actions).toEqual([{ kind: 'wait', reason: 'changes_requested', change: ref.id }]);
    expect(pushed?.actions).toEqual([{ kind: 'wait', reason: 'changes_requested', change: ref.id }]);
  });

  it('reads why the checks fail only when deciding needs it, and decides again with it', async () => {
    const { ref, id } = await addChange(1);
    await addTask(1, 'in_review', id);
    code.world.setCheck(ref, 'ci', 'failure');

    const planned = await planWork(deps(), 12);

    expect(failures).toEqual([Number(ref.id.split('#')[1])]);
    expect(planned?.actions).toEqual([{ kind: 'fix_checks', change: ref.id, signature: 'abc' }]);
  });

  it('reads all the open changes of a stack in one read of the code host, not one each', async () => {
    const first = await addChange(1);
    const second = await addChange(2);
    await addTask(1, 'in_review', first.id);
    await addTask(2, 'in_review', second.id);
    const many = vi.spyOn(code, 'getChanges');
    const one = vi.spyOn(code, 'getChange');

    const planned = await planWork(deps(), 12);

    expect(planned?.snapshot.changes.map((c) => c.key)).toEqual([first.ref.id, second.ref.id]);
    expect(many).toHaveBeenCalledTimes(1);
    expect(one).not.toHaveBeenCalled();
  });

  it('takes a change merged since the model last heard out of the stack, with its task merged', async () => {
    const { ref, id } = await addChange(1);
    await addTask(1, 'in_review', id);
    code.world.mergeByHand(ref, ana);

    const planned = await planWork(deps(), 12);

    expect(planned?.snapshot.changes).toEqual([]);
    expect(planned?.snapshot.tasks).toEqual([{ position: 1, state: 'merged', changeState: 'merged' }]);
    expect(planned?.actions).toEqual([{ kind: 'finish' }]);
  });

  it('asks whether there is a spec only for a work with nothing at all', async () => {
    await addTask(1, 'pending');
    const started = await planWork(deps(), 12);
    await db.deleteFrom('tasks').execute();

    const empty = await planWork(deps(), 12);

    expect(started?.actions).toEqual([{ kind: 'start_task', position: 1 }]);
    expect(empty?.actions).toEqual([{ kind: 'block', reason: 'empty_checklist' }]);
    expect(specAsked).toBe(1);
  });

  // A fix tried before the spec left its task, and the plan was cut: the
  // planner took that task for the whole work, and it ended done with it.
  describe('a work whose spec merged after a fix that stopped to ask', () => {
    const startedAt = '2026-12-17T10:00:00.000Z';
    const withSpec = (state: RunState | null) => deps({ hasSpec: async () => true, planRun: async () => (state ? { state, startedAt } : null) });

    const askPlan = (planPending: string) =>
      db
        .updateTable('works')
        .set({ options: JSON.stringify({ planned: true, planPending, planBase: 0 }) })
        .where('id', '=', work)
        .execute();

    beforeEach(async () => {
      await addTask(1, 'pending');
      await askPlan('2026-12-17T09:55:00.000Z');
    });

    it("runs the plan of a second spec, whatever came of the first one's", async () => {
      // Arrange
      await askPlan('2026-12-17T12:00:00.000Z');

      // Act
      const result = await planWork(withSpec('ok'), 12);

      // Assert
      expect(result?.actions).toEqual([{ kind: 'plan' }]);
    });

    it.each<[string, RunState | null, Action]>([
      ['waits while the plan runs', 'running', { kind: 'wait', reason: 'plan' }],
      ['blocks when its process died', 'cut', { kind: 'block', reason: 'empty_checklist' }],
      ['blocks when it ended without slices', 'ok', { kind: 'block', reason: 'empty_checklist' }],
      ['runs it again after the quota cut it', 'usage_limit', { kind: 'plan' }],
      ['runs it again after a person cancelled it (#1192)', 'cancelled', { kind: 'plan' }],
      ['runs it when it never did', null, { kind: 'plan' }],
    ])('%s, and never starts the old task', async (_, state, expected) => {
      const result = await planWork(withSpec(state), 12);

      expect(result?.actions).toEqual([expected]);
    });

    it('runs the plan again once a person takes the work up after it was cut, and not for a block from before', async () => {
      // Arrange
      const resolved = (at: string) =>
        db
          .insertInto('blocks')
          .values({ entity_type: 'work', entity_id: work, reason: 'labeled', cause: 'needs_info', detail: null, unblock: '{}' })
          .returning('id')
          .executeTakeFirstOrThrow()
          .then(({ id }) =>
            db
              .updateTable('blocks')
              .set({ resolved_at: new Date(at) })
              .where('id', '=', id)
              .execute(),
          );
      await resolved('2026-12-17T09:00:00.000Z');
      const before = await planWork(withSpec('cut'), 12);
      await resolved('2026-12-17T10:30:00.000Z');

      // Act
      const after = await planWork(withSpec('cut'), 12);

      // Assert
      expect(before?.actions).toEqual([{ kind: 'block', reason: 'empty_checklist' }]);
      expect(after?.actions).toEqual([{ kind: 'plan' }]);
    });
  });

  it('answers first what waits from the tablero on a change, and not what was already answered (§8 step 4)', async () => {
    const { ref, id } = await addChange(1);
    await addTask(1, 'in_review', id);
    code.world.setCheck(ref, 'ci', 'failure');
    const pr = Number(ref.id.split('#')[1]);
    const requests = async (n: number) => (await waitingCommands(db, REPO, n, TABLERO_MENTION_KINDS)).length;
    const { command } = await createCommand(db, { repo: REPO, number: pr, kind: 'adjust', args: { text: 'Que redondee' }, requestedBy: 'ana' });
    const asked = await planWork(deps({ requests }), 12);
    await finishCommand(db, command.id);

    const answered = await planWork(deps({ requests }), 12);

    expect(asked?.actions).toEqual([{ kind: 'answer', change: ref.id }]);
    expect(asked?.snapshot.changes).toEqual([expect.objectContaining({ requests: 1 })]);
    expect(answered?.actions).toEqual([{ kind: 'fix_checks', change: ref.id, signature: 'abc' }]);
  });

  it('says nothing of an issue the model does not have', async () => {
    const planned = await planWork(deps(), 99);

    expect(planned).toBeNull();
  });
});
