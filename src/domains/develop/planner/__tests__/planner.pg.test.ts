import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { ExternalRef } from '@platform/integrations/contract/common.js';
import { FakeCode } from '@platform/integrations/fakes/code.js';
import type { Counters, PlannerDeps } from '../types.js';
import { planWork } from '../planner.js';
import { TABLERO_MENTION_KINDS } from '@platform/commands/mentions.js';
import { createCommand, finishCommand, waitingCommands } from '@platform/commands/store.js';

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

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of ['events', 'commands', 'external_refs', 'tasks', 'changes', 'works', 'projects', 'workspaces', 'connections'] as const) {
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
