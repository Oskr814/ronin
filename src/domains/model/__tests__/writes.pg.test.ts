import type { TaskView } from '@platform/integrations/contract/issues.js';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { workBaseOf } from '../work-base.js';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { AgentQuotaError } from '@platform/agents/errors.js';
import { repoAccount, repoAgentResource } from '@platform/agents/repo-agent.js';
import { InvalidMoveError } from '@domains/model/work/states.js';
import type { CodeIntegration } from '@platform/integrations/contract/code.js';
import type { IssuesIntegration } from '@platform/integrations/contract/issues.js';
import { ModelWrites } from '../writes.js';
import { settleModelBlocks, settleQuotaBlocks } from '../quota-blocks.js';

const blocks = vi.hoisted(() => ({ value: {} as Record<string, { reason: string; url: string; at: string; prUrl?: string }> }));
vi.mock('@platform/state/local-state.js', () => ({ getBlocks: async () => blocks.value }));

// The model's writes (#501, plan B, B2c) against a real Postgres: what each
// of the tick's writes leaves in the model, through the core, and the
// reflection each one queues.
describe.skipIf(!TEST_DATABASE_URL)("the model's writes", () => {
  let db: Db;
  let drop: () => Promise<void>;
  let conn: string;
  let project: string;
  let work: string;
  let model: ModelWrites;
  const REPO = 'contoso/contoso';

  beforeAll(async () => ({ db, drop } = await testDb()));
  afterAll(async () => drop());

  beforeEach(async () => {
    for (const table of [
      'outbox',
      'events',
      'blocks',
      'external_refs',
      'tasks',
      'changes',
      'works',
      'projects',
      'workspaces',
      'connections',
      'identity_accounts',
      'users',
    ] as const) {
      await db.deleteFrom(table).execute();
    }

    blocks.value = {};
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
    work = await addWork(12, 'new');
    model = new ModelWrites({ db, repo: REPO, source: 'tick' });
  });

  async function addWork(issue: number, state: 'new' | 'ready' | 'in_progress'): Promise<string> {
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
    await db
      .insertInto('external_refs')
      .values({ entity_type: 'work', entity_id: id, connection_id: conn, kind: 'work', external_id: `${REPO}#${issue}` })
      .execute();

    return id;
  }

  const workRow = () => db.selectFrom('works').select(['state', 'attempts', 'runner_id']).where('id', '=', work).executeTakeFirstOrThrow();
  const tasks = () => db.selectFrom('tasks').select(['position', 'title', 'state', 'change_id']).where('work_id', '=', work).orderBy('position').execute();
  const kinds = async () => (await db.selectFrom('events').select(['kind', 'source']).orderBy('id').execute()).map((e) => `${e.source}:${e.kind}`);
  const titles = ['El total con IVA', 'El recibo'];
  const pr = (number: number, draft = false) => ({
    number,
    url: `https://github.com/${REPO}/pull/${number}`,
    branch: `ronin/12/slice-${number}`,
    draft,
    headSha: 'abc',
  });

  it('moves the work through the core, as the tick says', async () => {
    await model.state(12, 'ready');
    await model.state(12, 'in-progress');

    expect((await workRow()).state).toBe('in_progress');
    expect(await kinds()).toEqual(['tick:work.state', 'tick:work.state']);
  });

  it("creates the plan's tasks once, a new title follows, and one left over goes unless it had a change", async () => {
    await model.planTasks(12, [...titles, 'El correo', 'El PDF']);
    await db.updateTable('works').set({ state: 'in_progress' }).where('id', '=', work).execute();
    await model.slicePr(12, 3, pr(41));

    await model.planTasks(12, ['El total con IVA incluido', 'El recibo']);

    const change = (await db.selectFrom('changes').select('id').executeTakeFirstOrThrow()).id;
    expect(await tasks()).toEqual([
      { position: 1, title: 'El total con IVA incluido', state: 'pending', change_id: null },
      { position: 2, title: 'El recibo', state: 'pending', change_id: null },
      { position: 4, title: 'El PDF', state: 'in_review', change_id: change },
    ]);
    expect((await kinds()).filter((k) => k.startsWith('tick:task.'))).toEqual([
      'tick:task.created',
      'tick:task.created',
      'tick:task.created',
      'tick:task.created',
      'tick:task.state',
      'tick:task.updated',
      'tick:task.removed',
    ]);
  });

  it('drops the task of a fix tried before the spec when its plan is asked for, and takes the slices of the plan', async () => {
    // Arrange
    await model.seedTask(12, 'Fix — El total');

    // Act
    await model.awaitPlan(12);
    const waiting = await tasks();
    await model.planTasks(12, titles);

    // Assert
    expect(waiting).toEqual([]);
    expect((await tasks()).map((t) => [t.position, t.title, t.state])).toEqual([
      [1, 'El total con IVA', 'pending'],
      [2, 'El recibo', 'pending'],
    ]);
    const { options } = await db.selectFrom('works').select('options').where('id', '=', work).executeTakeFirstOrThrow();
    expect(options).toEqual({ planned: true, planBase: 0 });
  });

  it('keeps a task with its change when the plan is asked for: the slices go after it, and its merge alone ends nothing', async () => {
    // Arrange
    await db.updateTable('works').set({ state: 'in_progress' }).where('id', '=', work).execute();
    await model.seedTask(12, 'Fix — El total');
    await model.slicePr(12, 0, pr(40));
    await model.awaitPlan(12);
    await model.sliceMerged(12, 0, 40);

    // Act
    const finished = await model.finishMerged(12);
    await model.planTasks(12, [
      { title: 'El IVA', body: 'Suma el IVA.', dependsOn: [] },
      { title: 'El recibo', body: 'Lo muestra.', dependsOn: [1] },
    ]);

    // Assert
    expect(finished).toBeNull();
    const rows = await db.selectFrom('tasks').select(['position', 'title', 'state', 'depends_on']).where('work_id', '=', work).orderBy('position').execute();
    expect(rows).toEqual([
      { position: 1, title: 'Fix — El total', state: 'merged', depends_on: [] },
      { position: 2, title: 'El IVA', state: 'pending', depends_on: [] },
      { position: 3, title: 'El recibo', state: 'pending', depends_on: [2] },
    ]);
  });

  it('keeps the requirements each part covers, and never sends them to the tracker (#1355)', async () => {
    // Arrange
    const covers = async () =>
      (await db.selectFrom('tasks').select(['title', 'covers']).where('work_id', '=', work).orderBy('position').execute()).map((t) => t.covers);
    const parts = [
      { title: 'El IVA', body: 'Suma el IVA.', dependsOn: [], covers: ['R1', 'R2'] },
      { title: 'El recibo', body: 'Lo muestra.', dependsOn: [1] },
    ];

    // Act
    await model.planTasks(12, parts);
    const first = await covers();
    await model.planTasks(12, [parts[0]!, { ...parts[1]!, covers: ['R3'] }]);

    // Assert
    expect(first).toEqual([['R1', 'R2'], []]);
    expect(await covers()).toEqual([['R1', 'R2'], ['R3']]);
    const sent = await db.selectFrom('outbox').select('payload').where('operation', '=', 'issues.reflectTasks').execute();
    expect(JSON.stringify(sent)).not.toContain('R1');
  });

  it("keeps a pull request's title and author, and the ones it had when a read comes without them (#1293)", async () => {
    // Arrange
    const shown = () => db.selectFrom('changes').select(['title', 'author']).executeTakeFirstOrThrow();
    await model.slicePr(12, 0, { ...pr(40), title: 'El total', author: 'ronin-agent' });

    // Act
    await model.slicePr(12, 0, pr(40));
    const kept = await shown();
    await model.slicePr(12, 0, { ...pr(40), title: 'El total con descuento', author: 'ronin-agent' });

    // Assert
    expect(kept).toEqual({ title: 'El total', author: 'ronin-agent' });
    expect(await shown()).toEqual({ title: 'El total con descuento', author: 'ronin-agent' });
  });

  it('marks a planned work, so the tick no longer takes it as a direct issue', async () => {
    await model.planTasks(12, titles);

    const { options } = await db.selectFrom('works').select('options').where('id', '=', work).executeTakeFirstOrThrow();
    expect(options).toMatchObject({ planned: true });
  });

  it('keeps the technical proposal a run left, the last one, and reads it back (#839)', async () => {
    const technical = (scope: 'A1' | 'A2') => ({
      proposal: {
        files: ['src/total.ts'],
        creates: { screen: false, route: false, endpoint: false },
        schema: false,
        dependencies: [],
        integrations: [],
        approach: 'Sumar el IVA',
        ruleDefined: true,
        found: true,
      },
      estimate: { scope, reasons: [] },
      app: 'webapp',
      at: '2026-12-05T10:00:00.000Z',
    });

    await model.propose(12, technical('A2'));
    await model.propose(12, technical('A1'));

    expect(await model.technical(12)).toEqual(technical('A1'));
    expect((await kinds()).filter((k) => k === 'tick:work.proposed')).toHaveLength(2);
  });

  it('reads no proposal from a work that has none', async () => {
    expect(await model.technical(12)).toBeNull();
  });

  it('pauses a work with who and why, keeps the rest of its options, and resumes it (#973)', async () => {
    // Arrange
    await db
      .updateTable('works')
      .set({ options: JSON.stringify({ planned: true }) })
      .where('id', '=', work)
      .execute();

    // Act
    await model.pause(12, 'persona', { reason: 'la slice 3 depende de un cambio a mano' });
    const paused = await model.paused(12);
    await model.pause(12, 'persona', null);

    // Assert
    expect(paused).toEqual({ by: 'persona', at: expect.any(String), reason: 'la slice 3 depende de un cambio a mano' });
    expect(await model.paused(12)).toBeNull();
    expect((await db.selectFrom('works').select('options').where('id', '=', work).executeTakeFirstOrThrow()).options).toEqual({ planned: true });
    expect((await kinds()).filter((k) => k.startsWith('tick:work.paused') || k.startsWith('tick:work.resumed'))).toEqual([
      'tick:work.paused',
      'tick:work.resumed',
    ]);
  });

  it("seeds a direct issue's one task, only when it has none", async () => {
    await model.seedTask(12, 'Fix — El total');
    await model.seedTask(12, 'Fix — Otro título');

    expect(await tasks()).toEqual([{ position: 1, title: 'Fix — El total', state: 'pending', change_id: null }]);
  });

  it("opens a task's change through the code integration of the workspace, tied to its work, and writes it", async () => {
    await db.updateTable('works').set({ state: 'in_progress' }).where('id', '=', work).execute();
    await model.planTasks(12, titles);
    const code = (
      await db
        .insertInto('connections')
        .values({ integration: 'github', name: 'Código', roles: ['code'], actor_profile: 'service_account', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db.updateTable('workspaces').set({ code_connection_id: code }).execute();
    const asked: unknown[] = [];
    const opened: unknown[] = [];
    const opening = new ModelWrites({
      db,
      repo: REPO,
      source: 'tick',
      integrations: {
        issues: async (id) =>
          ({
            changeReference: async (ref: unknown, opts: unknown) => {
              asked.push([id, ref, opts]);
              return 'Parte de #12';
            },
          }) as never,
        code: async (id) =>
          ({
            openChange: async (input: unknown) => {
              opened.push([id, input]);
              return { connectionId: id, kind: 'change', id: `${REPO}#40`, url: `https://github.com/${REPO}/pull/40` };
            },
          }) as never,
      },
    });

    const result = await opening.openChange(12, 1, {
      branch: 'ronin/12/slice-2',
      base: 'main',
      title: 'El recibo',
      body: '## Qué cambió',
      draft: false,
      closes: false,
    });

    expect(result).toEqual({ number: 40, url: `https://github.com/${REPO}/pull/40` });
    expect(asked).toEqual([[conn, { connectionId: conn, kind: 'work', id: `${REPO}#12` }, { closes: false, project: { repo: REPO } }]]);
    expect(opened).toEqual([
      [
        code,
        {
          project: { repo: REPO },
          branch: 'ronin/12/slice-2',
          base: 'main',
          title: 'El recibo',
          body: 'Parte de #12 <!-- ronin:work -->\n\n## Qué cambió',
          draft: false,
        },
      ],
    ]);
    const ref = await db.selectFrom('external_refs').select(['connection_id', 'external_id']).where('entity_type', '=', 'change').executeTakeFirstOrThrow();
    expect(ref).toEqual({ connection_id: code, external_id: `${REPO}#40` });
    expect((await db.selectFrom('changes').select('title').executeTakeFirstOrThrow()).title).toBe('El recibo');
    expect((await tasks()).map((t) => t.state)).toEqual(['pending', 'in_review']);
  });

  it("opens a spec's PR as the work's change with no task, only linking the work, and the same branch again is the same change (B7b)", async () => {
    const code = (
      await db
        .insertInto('connections')
        .values({ integration: 'github', name: 'Código', roles: ['code'], actor_profile: 'service_account', config: '{}' })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    await db.updateTable('workspaces').set({ code_connection_id: code }).execute();
    const asked: unknown[] = [];
    const bodies: string[] = [];
    const opening = new ModelWrites({
      db,
      repo: REPO,
      source: 'tick',
      integrations: {
        issues: async () =>
          ({
            changeReference: async (_ref: unknown, opts: { closes: boolean }) => (asked.push(opts.closes), opts.closes ? 'Closes #12' : 'Parte de #12'),
          }) as never,
        code: async (id) =>
          ({
            openChange: async (input: { body: string }) => (
              bodies.push(input.body),
              { connectionId: id, kind: 'change', id: `${REPO}#45`, url: `https://github.com/${REPO}/pull/45` }
            ),
          }) as never,
      },
    });
    const input = { branch: 'ronin/12/spec', base: 'main', title: 'Spec: el total', body: '## El spec', draft: false };

    const first = await opening.openWorkChange(12, input);
    const again = await opening.openWorkChange(12, input);

    expect(first).toEqual({ number: 45, url: `https://github.com/${REPO}/pull/45` });
    expect(again).toEqual(first);
    expect(asked).toEqual([false, false]);
    expect(bodies[0]).toBe('Parte de #12 <!-- ronin:work -->\n\n## El spec');
    const changes = await db.selectFrom('changes').select(['work_id', 'branch', 'state']).execute();
    expect(changes).toEqual([{ work_id: work, branch: 'ronin/12/spec', state: 'open' }]);
    expect(await tasks()).toEqual([]);
    expect((await workRow()).state).toBe('new');
  });

  it("finds the work a spec's PR is the change of, and leaves the spec's links on its issue once (B7c)", async () => {
    let body = 'Que sume el IVA';
    const written: string[] = [];
    const tracking = new ModelWrites({
      db,
      repo: REPO,
      source: 'tick',
      integrations: {
        issues: async () =>
          ({
            get: async () => ({ body }),
            updateBody: async (_ref: unknown, next: string) => void written.push((body = next)),
          }) as never,
        code: async () => ({}) as never,
      },
    });
    await tracking.slicePr(12, 0, pr(45));
    await db.deleteFrom('tasks').execute();
    const links = '- [docs/ronin/specs/a.md](https://github.com/northwind/shoppingcart/blob/main/docs/ronin/specs/a.md)';

    const found = await tracking.workOfChange(45);
    const missing = await tracking.workOfChange(99);
    await tracking.addSpecLinks(12, links);
    await tracking.addSpecLinks(12, links);

    expect(found).toEqual({ workId: work, ref: { connectionId: conn, kind: 'work', id: `${REPO}#12` }, key: `${REPO}#12`, url: null });
    expect(missing).toBeNull();
    expect(written).toEqual([`Que sume el IVA\n\n## Spec\n\n${links}\n`]);
  });

  // A request's work whose spec merged, with its plan cut before its slices:
  // without the mark the tick took it as a direct issue and never planned it again.
  it('marks the work of a merged spec as planned, before its plan leaves any slice', async () => {
    // Arrange
    const tracking = new ModelWrites({
      db,
      repo: REPO,
      source: 'tick',
      integrations: { issues: async () => ({ get: async () => ({ body: '' }), updateBody: async () => {} }) as never, code: async () => ({}) as never },
    });

    // Act
    await tracking.addSpecLinks(12, '- [docs/ronin/specs/a.md](https://github.com/northwind/shoppingcart/blob/main/docs/ronin/specs/a.md)');

    // Assert
    const { options } = await db.selectFrom('works').select('options').where('id', '=', work).executeTakeFirstOrThrow();
    expect(options).toMatchObject({ planned: true });
    expect(await tasks()).toEqual([]);
  });

  // #501, B6a: the tick works a work of another tracker by its issue there,
  // without importing anything.
  describe('a work of another tracker', () => {
    let linear: string;
    let code: string;
    const ref = () => ({ connectionId: linear, kind: 'work' as const, id: 'b6a-uuid' });
    const said: unknown[] = [];
    const tracker = () => ({
      changeReference: async () => 'Fixes ENG-12',
      linkChange: async () => {},
      comment: async (on: unknown, body: string, key: string) => (
        said.push([on, body, key]),
        { connectionId: linear, kind: 'comment', id: 'c1', url: 'https://linear.app/x/c1' }
      ),
      get: async (on: unknown) => ({ ref: on, key: 'ENG-12', title: 'El total', body: 'Que sume el IVA', url: 'https://linear.app/x/ENG-12' }),
      comments: async (_on: unknown, opts: unknown) => [{ author: 'Ana', body: `los últimos ${JSON.stringify(opts)}`, createdAt: new Date(0) }],
    });
    let other: ModelWrites;

    beforeEach(async () => {
      said.length = 0;
      linear = (
        await db
          .insertInto('connections')
          .values({ integration: 'linear', name: 'Linear', roles: ['issues'], actor_profile: 'personal', config: '{}' })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;
      code = (
        await db
          .insertInto('connections')
          .values({ integration: 'github', name: 'Código', roles: ['code'], actor_profile: 'service_account', config: '{}' })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;
      await db.updateTable('workspaces').set({ code_connection_id: code }).execute();
      await db.updateTable('external_refs').set({ connection_id: linear, external_id: 'b6a-uuid' }).where('entity_id', '=', work).execute();
      await db.updateTable('works').set({ key: 'ENG-12' }).where('id', '=', work).execute();
      other = new ModelWrites({
        db,
        repo: REPO,
        source: 'tick',
        integrations: {
          issues: async () => tracker() as never,
          code: async (id) =>
            ({
              openChange: async (input: { body: string }) => (
                said.push([id, input.body]),
                { connectionId: id, kind: 'change', id: `${REPO}#40`, url: `https://github.com/${REPO}/pull/40` }
              ),
            }) as never,
        },
      });
    });

    it('opens its block with the reason ronin kept by its key: it has no number', async () => {
      blocks.value = { 'ENG-12': { reason: 'CI nunca reportó resultados', url: 'https://linear.app/x/issue/ENG-12', at: '2026-11-20T02:50:25.000Z' } };

      await other.blocked(ref());

      const open = await db.selectFrom('blocks').select(['reason', 'detail']).where('resolved_at', 'is', null).execute();
      expect(open).toEqual([{ reason: 'labeled', detail: 'CI nunca reportó resultados' }]);
    });

    it('seeds its task, starts it and opens its change with the reference of its tracker', async () => {
      await other.seedTask(ref(), 'Fix — El total');
      await other.state(ref(), 'in-progress');

      const opened = await other.openChange(ref(), 0, {
        branch: 'ronin/eng-12/slice-1',
        base: 'main',
        title: 'El total',
        body: '## Qué cambió',
        draft: false,
        closes: true,
      });

      expect(opened).toEqual({ number: 40, url: `https://github.com/${REPO}/pull/40` });
      expect(said).toEqual([[code, 'Fixes ENG-12 <!-- ronin:work -->\n\n## Qué cambió']]);
      expect(await other.slices(ref())).toEqual([{ index: 0, title: 'Fix — El total', checked: false, prNumber: 40 }]);
      expect((await workRow()).state).toBe('in_review');
      // Linear doesn't see the change on its own: its link goes out (B6d).
      const link = await db.selectFrom('outbox').select(['operation', 'payload']).where('operation', '=', 'issues.linkChange').executeTakeFirstOrThrow();
      expect(link.payload).toEqual({ ref: ref(), url: `https://github.com/${REPO}/pull/40`, title: 'El total' });
    });

    it('says what stops it: an open block, not the quota', async () => {
      const none = await other.stopped(ref());
      await db.insertInto('blocks').values({ entity_type: 'work', entity_id: work, reason: 'quota_exhausted', unblock: '{}' }).execute();
      const quota = await other.stopped(ref());
      await db.insertInto('blocks').values({ entity_type: 'work', entity_id: work, reason: 'closed_outside', unblock: '{}' }).execute();

      expect([none, quota, await other.stopped(ref())]).toEqual([null, null, 'closed_outside']);
    });

    // #713: a workspace that moved from GitHub Issues keeps the GitHub issue of its works.
    it("comments on the tracker's issue when asked by the work's GitHub issue", async () => {
      const github = (
        await db
          .insertInto('connections')
          .values({ integration: 'github', name: 'GitHub', roles: ['issues'], actor_profile: 'service_account', config: '{}' })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;
      await db.updateTable('workspaces').set({ issues_connection_id: linear }).execute();
      await db
        .insertInto('external_refs')
        .values({ entity_type: 'work', entity_id: work, connection_id: github, kind: 'work', external_id: `${REPO}#476` })
        .execute();

      await other.comment(476, 'Una pregunta');

      expect((said[0] as unknown[])[0]).toEqual(ref());
    });

    it('comments on its issue there once per text, and reads the issue and its last comments', async () => {
      await other.comment(ref(), 'Una pregunta');
      await other.comment(ref(), 'Una pregunta');

      const read = await other.conversation(ref(), 5);

      expect(said).toHaveLength(2);
      expect(said[0]).toEqual([ref(), 'Una pregunta', expect.stringMatching(new RegExp(`^comment:${work}:`))]);
      expect(said[1]).toEqual(said[0]);
      expect(read).toEqual({
        work: expect.objectContaining({ key: 'ENG-12', title: 'El total' }),
        comments: [{ author: 'Ana', body: 'los últimos {"last":5}', createdAt: new Date(0) }],
      });
    });
  });

  it('reads the tasks as slices: merged or not, and their PR', async () => {
    await db.updateTable('works').set({ state: 'in_progress' }).where('id', '=', work).execute();
    await model.planTasks(12, titles);
    await model.slicePr(12, 0, pr(40));
    await model.sliceMerged(12, 0, 40);
    await model.slicePr(12, 1, pr(41));

    expect(await model.slices(12)).toEqual([
      { index: 0, title: 'El total con IVA', checked: true, prNumber: 40 },
      { index: 1, title: 'El recibo', checked: false, prNumber: 41 },
    ]);
  });

  it("keeps each slice's detail and the slices it needs, which follow a new plan (#1002)", async () => {
    await model.planTasks(12, [
      { title: 'El total con IVA', body: 'Suma el IVA.', dependsOn: [] },
      { title: 'El recibo', body: 'Muestra el total.', dependsOn: [1] },
    ]);
    await model.planTasks(12, [
      { title: 'El total con IVA', body: 'Suma el IVA y redondea.', dependsOn: [] },
      { title: 'El recibo', body: 'Muestra el total.', dependsOn: [1] },
    ]);

    const slices = await model.slices(12);

    expect(slices).toEqual([
      { index: 0, title: 'El total con IVA', checked: false, prNumber: null, detail: { body: 'Suma el IVA y redondea.', dependsOn: [] } },
      { index: 1, title: 'El recibo', checked: false, prNumber: null, detail: { body: 'Muestra el total.', dependsOn: [1] } },
    ]);
    expect((await kinds()).filter((k) => k.startsWith('tick:task.'))).toEqual(['tick:task.created', 'tick:task.created', 'tick:task.updated']);
  });

  it("a slice's PR creates its change and puts the task in review; the work is in review once nothing is in draft", async () => {
    await db.updateTable('works').set({ state: 'in_progress' }).where('id', '=', work).execute();
    await model.planTasks(12, [titles[0]!]);

    await model.slicePr(12, 0, pr(40, true));
    const drafted = (await workRow()).state;
    await model.slicePr(12, 0, pr(40, false));

    const change = await db.selectFrom('changes').select(['id', 'state', 'draft', 'branch', 'head_sha']).executeTakeFirstOrThrow();
    const ref = await db.selectFrom('external_refs').select(['external_id', 'connection_id']).where('entity_type', '=', 'change').executeTakeFirstOrThrow();
    expect(drafted).toBe('in_progress');
    expect(change).toMatchObject({ state: 'open', draft: false, branch: 'ronin/12/slice-40', head_sha: 'abc' });
    expect(ref).toEqual({ external_id: `${REPO}#40`, connection_id: conn });
    expect(await tasks()).toEqual([{ position: 1, title: 'El total con IVA', state: 'in_review', change_id: change.id }]);
    expect((await workRow()).state).toBe('in_review');
  });

  it('the merge of the last slice leaves the work in review until it closes, so the tracker never sees it in progress again (#773)', async () => {
    await db.updateTable('works').set({ state: 'in_progress' }).where('id', '=', work).execute();
    await model.planTasks(12, [titles[0]!]);
    await model.slicePr(12, 0, pr(40));

    await model.sliceMerged(12, 0, 40);
    await model.finishMerged(12);

    const reflected = await db.selectFrom('outbox').select('payload').where('operation', '=', 'issues.reflectState').orderBy('id').execute();
    expect(reflected.map((r) => (r.payload as { reflection: { state: string } }).reflection.state)).toEqual(['in_progress', 'in_review', 'done']);
  });

  it('a merged slice merges its change and its task, and the done label finishes the work', async () => {
    await db.updateTable('works').set({ state: 'in_progress' }).where('id', '=', work).execute();
    await model.planTasks(12, [titles[0]!]);
    await model.slicePr(12, 0, pr(40));

    await model.sliceMerged(12, 0, 40);
    await model.state(12, 'done');

    expect((await db.selectFrom('changes').select('state').executeTakeFirstOrThrow()).state).toBe('merged');
    expect((await tasks())[0]!.state).toBe('merged');
    expect((await workRow()).state).toBe('done');
  });

  it('a slice PR closed without merging closes its change, and opened again opens it (#838)', async () => {
    await db.updateTable('works').set({ state: 'in_progress' }).where('id', '=', work).execute();
    await model.planTasks(12, ['El total con IVA']);
    await model.slicePr(12, 0, pr(40));
    const change = async () => (await db.selectFrom('changes').select('state').executeTakeFirstOrThrow()).state;

    await model.sliceClosed(12, 40);
    await model.sliceClosed(12, 40);
    const closed = await change();
    await model.slicePr(12, 0, pr(40));

    expect(closed).toBe('closed');
    expect(await change()).toBe('open');
    expect((await kinds()).filter((k) => k.endsWith(':change.state'))).toHaveLength(2);
  });

  it("a spec's PR merged or closed ends the work's change, once (#772)", async () => {
    // Arrange
    const change = async (pr: number, state: 'open' | 'merged' | 'closed' = 'open') => {
      const { id } = await db
        .insertInto('changes')
        .values({ project_id: project, work_id: work, branch: 'ronin/12/spec', state })
        .returning('id')
        .executeTakeFirstOrThrow();
      await db
        .insertInto('external_refs')
        .values({ entity_type: 'change', entity_id: id, connection_id: conn, kind: 'change', external_id: `${REPO}#${pr}` })
        .execute();
      return id;
    };
    const merged = await change(50);
    const closed = await change(51);
    const state = async (id: string) => (await db.selectFrom('changes').select('state').where('id', '=', id).executeTakeFirstOrThrow()).state;

    // Act
    await model.workChangeEnded(12, 50, true);
    await model.workChangeEnded(12, 50, true);
    await model.workChangeEnded(12, 51, false);
    await model.workChangeEnded(12, 52, true);

    // Assert
    expect([await state(merged), await state(closed)]).toEqual(['merged', 'closed']);
    expect((await kinds()).filter((k) => k.endsWith(':change.state'))).toHaveLength(2);
  });

  it("fails on a move the core wouldn't make, and writes nothing", async () => {
    await model.state(12, 'ready');
    const before = await kinds();

    await expect(model.state(12, 'done')).rejects.toBeInstanceOf(InvalidMoveError);

    expect((await workRow()).state).toBe('ready');
    expect(await kinds()).toEqual(before);
  });

  it('counts the errors in a row of the work, and starts again from none', async () => {
    const counted = [await model.countAttempt(12), await model.countAttempt(12)];

    await model.resetAttempts(12);
    await model.resetAttempts(12);

    expect(counted).toEqual([1, 2]);
    expect((await workRow()).attempts).toBe(0);
    expect(await kinds()).toEqual(['tick:work.attempts', 'tick:work.attempts', 'tick:work.attempts']);
  });

  it('a runner takes the work, another one does not, and it lets it go only once it is no longer worked', async () => {
    await db.updateTable('works').set({ state: 'in_progress' }).where('id', '=', work).execute();

    const taken = [await model.claim(12, 'servidor'), await model.claim(12, 'servidor'), await model.claim(12, 'otro')];
    await model.release(12, 'servidor');
    const working = (await workRow()).runner_id;
    await model.blocked(12);
    await model.release(12, 'otro');
    await model.release(12, 'servidor');

    expect(taken).toEqual([true, true, false]);
    expect(working).toBe('servidor');
    expect((await workRow()).runner_id).toBeNull();
    expect((await kinds()).filter((k) => k.endsWith('work.runner'))).toEqual(['tick:work.runner', 'tick:work.runner']);
  });

  it("counts the attempts of a slice's PR on its change, and gives one back, never below none", async () => {
    await db.updateTable('works').set({ state: 'in_progress' }).where('id', '=', work).execute();
    await model.planTasks(12, [titles[0]!]);
    await model.slicePr(12, 0, pr(40));

    const counted = [
      await model.countChangeAttempt(12, 40, 1),
      await model.countChangeAttempt(12, 40, 1),
      await model.countChangeAttempt(12, 40, -1),
      await model.countChangeAttempt(12, 41, 1),
    ];
    await model.countChangeAttempt(12, 40, -1);
    await model.countChangeAttempt(12, 40, -1);

    expect(counted).toEqual([1, 2, 1, 0]);
    expect((await db.selectFrom('changes').select('attempts').executeTakeFirstOrThrow()).attempts).toBe(0);
  });

  it('opens the block of ronin:blocked as the import does, and a person resolves it', async () => {
    const ana = (await db.insertInto('users').values({ name: 'Ana' }).returning('id').executeTakeFirstOrThrow()).id;
    await db.insertInto('identity_accounts').values({ user_id: ana, integration: 'github', external_id: '7', login: 'Ana' }).execute();
    blocks.value = { '12': { reason: 'El checklist está vacío', url: `https://github.com/${REPO}/issues/12`, at: '2026-11-13T12:00:00.000Z' } };

    await model.blocked(12);
    const open = await db.selectFrom('blocks').select(['reason', 'detail', 'unblock']).where('resolved_at', 'is', null).execute();
    await new ModelWrites({ db, repo: REPO, source: 'dashboard' }).unblock(12, 'ana');

    expect(open).toEqual([{ reason: 'labeled', detail: 'El checklist está vacío', unblock: { source: 'repo_state', at: '2026-11-13T12:00:00.000Z' } }]);
    const resolved = await db.selectFrom('blocks').select(['resolved_by_user_id']).executeTakeFirstOrThrow();
    expect(resolved.resolved_by_user_id).toBe(ana);
    expect((await workRow()).state).toBe('in_progress');
    expect(await kinds()).toEqual(['tick:block.opened', 'dashboard:block.resolved', 'dashboard:work.state']);
  });

  describe('what a person does from the dashboard (B5c)', () => {
    const outbox = async () =>
      (await db.selectFrom('outbox').select(['operation', 'payload', 'on_behalf_of_user_id']).orderBy('id').execute()).map((r) => ({
        operation: r.operation,
        payload: r.payload as Record<string, unknown>,
        by: r.on_behalf_of_user_id,
      }));
    const issuesActing = (profile: 'service_account' | 'app' | 'personal', identity: { id: string; login: string } | null) => ({
      issues: async () => ({ actor: { profile, distinctActor: profile !== 'personal', identity } }) as unknown as IssuesIntegration,
      code: async () => ({}) as unknown as CodeIntegration,
    });
    let ana: string;

    beforeEach(async () => {
      ana = (await db.insertInto('users').values({ name: 'Ana' }).returning('id').executeTakeFirstOrThrow()).id;
      await db.insertInto('identity_accounts').values({ user_id: ana, integration: 'github', external_id: '7', login: 'ana' }).execute();
    });

    it("delegates a work: ready, and assigned to ronin's account when it's a service account's", async () => {
      const dashboard = new ModelWrites({
        db,
        repo: REPO,
        source: 'dashboard',
        integrations: issuesActing('service_account', { id: '99', login: 'ronin-bot' }),
      });

      await dashboard.delegate(12, 'ana');

      expect((await workRow()).state).toBe('ready');
      expect(await outbox()).toEqual([
        {
          operation: 'issues.assign',
          payload: { ref: { connectionId: conn, kind: 'work', id: `${REPO}#12` }, who: { id: '99', login: 'ronin-bot' } },
          by: ana,
        },
        { operation: 'issues.reflectState', payload: expect.objectContaining({ reflection: { state: 'ready', blocked: false } }), by: null },
      ]);
    });

    it('keeps the branch it was delegated on, and forgets it when delegated again on the main one (#1040)', async () => {
      const dashboard = new ModelWrites({ db, repo: REPO, source: 'dashboard' });

      await dashboard.delegate(12, 'ana', { base: 'ronin/app-123-total' });
      const kept = workBaseOf((await db.selectFrom('works').select('options').where('id', '=', work).executeTakeFirstOrThrow()).options);
      await dashboard.delegate(12, 'ana');
      const after = workBaseOf((await db.selectFrom('works').select('options').where('id', '=', work).executeTakeFirstOrThrow()).options);

      expect(kept).toEqual({ branch: 'ronin/app-123-total' });
      expect(after).toBeNull();
    });

    it('keeps the agent and level, or model, it was delegated with, and forgets them when delegated again without (#1137)', async () => {
      // Arrange
      const dashboard = new ModelWrites({ db, repo: REPO, source: 'dashboard' });
      const codex = (
        await db
          .insertInto('connections')
          .values({ integration: 'codex', name: 'Codex', roles: ['agent'], actor_profile: 'service_account', config: '{"account":"equipo"}' })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;
      const row = () => db.selectFrom('works').select(['options', 'agent_connection_id']).where('id', '=', work).executeTakeFirstOrThrow();

      // Act
      await dashboard.delegate(12, 'ana', { run: { agent: codex, level: 'fast' } });
      const level = await row();
      await dashboard.delegate(12, 'ana', { run: { agent: codex, model: 'gpt-9-luna' } });
      const model = await row();
      await dashboard.delegate(12, 'ana');
      const after = await row();

      // Assert
      expect(level).toEqual({ options: { run: { level: 'fast' } }, agent_connection_id: codex });
      expect(model).toEqual({ options: { run: { model: 'gpt-9-luna' } }, agent_connection_id: codex });
      expect(after).toEqual({ options: {}, agent_connection_id: null });
    });

    it("delegates without assigning when ronin acts as an app or as the dev's own account", async () => {
      await new ModelWrites({ db, repo: REPO, source: 'dashboard', integrations: issuesActing('app', { id: '5', login: 'ronin[bot]' }) }).delegate(12, 'ana');
      const second = await addWork(13, 'new');
      await new ModelWrites({ db, repo: REPO, source: 'dashboard', integrations: issuesActing('personal', { id: '7', login: 'ana' }) }).delegate(13, 'ana');

      expect((await outbox()).map((w) => w.operation)).toEqual(['issues.reflectState', 'issues.reflectState']);
      expect((await db.selectFrom('works').select('state').where('id', '=', second).executeTakeFirstOrThrow()).state).toBe('ready');
    });

    it('closes a work as done or discarded: its blocks resolve, its runner lets it go, and the tracker reflects it', async () => {
      await model.state(12, 'in-progress');
      await model.claim(12, 'runner-1');
      await model.blocked(12);
      const discarded = await addWork(13, 'ready');

      await new ModelWrites({ db, repo: REPO, source: 'dashboard' }).close(12, 'done', 'ana');
      await new ModelWrites({ db, repo: REPO, source: 'dashboard' }).close(13, 'discarded', null);

      expect(await workRow()).toMatchObject({ state: 'done', runner_id: null });
      expect((await db.selectFrom('works').select('state').where('id', '=', discarded).executeTakeFirstOrThrow()).state).toBe('discarded');
      expect(await db.selectFrom('blocks').select(['resolved_by_user_id']).where('resolved_at', 'is not', null).execute()).toEqual([
        { resolved_by_user_id: ana },
      ]);
      expect((await outbox()).map((w) => w.payload.reflection).slice(-2)).toEqual([
        { state: 'done', blocked: false },
        { state: 'discarded', blocked: false },
      ]);
    });

    it("can't mark as done a work that didn't start", async () => {
      await expect(new ModelWrites({ db, repo: REPO, source: 'dashboard' }).close(12, 'done', 'ana')).rejects.toBeInstanceOf(InvalidMoveError);

      expect((await workRow()).state).toBe('new');
    });

    it('leaves out what a run still on it writes of its state once a person closed it', async () => {
      await model.state(12, 'in-progress');
      await new ModelWrites({ db, repo: REPO, source: 'dashboard' }).close(12, 'discarded', 'ana');

      await model.state(12, 'in-progress');
      await model.blocked(12);
      await model.unblock(12, null);

      expect((await workRow()).state).toBe('discarded');
      expect(await db.selectFrom('blocks').select('id').execute()).toEqual([]);
    });

    it('unblocks and closes a work of another tracker by its issue there, without importing anything', async () => {
      const linear = (
        await db
          .insertInto('connections')
          .values({ integration: 'linear', name: 'Linear', roles: ['issues'], actor_profile: 'service_account', config: '{}' })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;
      await db.updateTable('external_refs').set({ connection_id: linear, external_id: 'ENG-12' }).where('entity_id', '=', work).execute();
      await db.updateTable('works').set({ state: 'in_progress' }).where('id', '=', work).execute();
      await db.insertInto('blocks').values({ entity_type: 'work', entity_id: work, reason: 'labeled', unblock: '{}' }).execute();
      const dashboard = new ModelWrites({ db, repo: REPO, source: 'dashboard' });
      const ref = { connectionId: linear, kind: 'work' as const, id: 'ENG-12' };

      await dashboard.unblock(ref, 'ana');
      const unblocked = await db.selectFrom('blocks').select('resolved_by_user_id').executeTakeFirstOrThrow();
      await dashboard.close(ref, 'done', 'ana');

      expect(unblocked.resolved_by_user_id).toBe(ana);
      expect((await workRow()).state).toBe('done');
      expect((await outbox()).at(-1)).toMatchObject({ payload: { ref, reflection: { state: 'done', blocked: false } } });
    });
  });

  describe('a work a merge finished', () => {
    const outbox = () => db.selectFrom('outbox').select(['operation', 'payload']).orderBy('id').execute();

    beforeEach(async () => {
      await model.planTasks(12, titles);
      await db.updateTable('works').set({ state: 'in_progress', runner_id: 'runner-1' }).where('id', '=', work).execute();
    });

    it('is done once every task merged, closed outside or not: its blocks resolve and the tracker reflects it', async () => {
      await db.updateTable('tasks').set({ state: 'merged' }).where('work_id', '=', work).execute();
      await db.insertInto('blocks').values({ entity_type: 'work', entity_id: work, reason: 'closed_outside', unblock: '{}' }).execute();

      const finished = await model.finishMerged(12);

      expect(finished).toBe(work);
      expect(await workRow()).toMatchObject({ state: 'done', runner_id: null });
      expect(await db.selectFrom('blocks').select('id').where('resolved_at', 'is', null).execute()).toEqual([]);
      expect((await outbox()).at(-1)).toMatchObject({ operation: 'issues.reflectState', payload: { reflection: { state: 'done', blocked: false } } });
    });

    it('stays as it is while a task is left to merge', async () => {
      await db.updateTable('tasks').set({ state: 'merged' }).where('work_id', '=', work).where('position', '=', 1).execute();

      const finished = await model.finishMerged(12);

      expect(finished).toBeNull();
      expect((await workRow()).state).toBe('in_progress');
    });
  });

  describe('a work whose agent ran out of quota', () => {
    const RESET = '2026-11-14T18:00:00.000Z';
    const quotaBlocks = () => db.selectFrom('blocks').select(['reason', 'detail', 'unblock', 'resolved_at']).where('reason', '=', 'quota_exhausted').execute();
    const events = () => db.selectFrom('events').select(['kind', 'source', 'payload']).orderBy('id').execute();

    it('opens its block with the account and the reset, naming the PR whose run waited', async () => {
      const gated = new AgentQuotaError('sin cuota', { resetAt: RESET, window: 'five_hour', gated: true });

      await model.quotaWait(12, gated, 40);

      expect(await quotaBlocks()).toEqual([
        {
          reason: 'quota_exhausted',
          detail: `La cuenta de Claude ${repoAccount().account} se quedó sin cuota`,
          unblock: { resolveAt: RESET, resource: repoAgentResource(), window: 'five_hour' },
          resolved_at: null,
        },
      ]);
      expect((await events()).map((e) => [e.kind, e.payload])).toEqual([
        ['block.opened', expect.objectContaining({ reason: 'quota_exhausted', change: `${REPO}#40`, cut: false })],
      ]);
    });

    it('writes nothing for a wait on the same reset, and moves a later one', async () => {
      await model.quotaWait(12, new AgentQuotaError('sin cuota', { resetAt: RESET, gated: true }));

      await model.quotaWait(12, new AgentQuotaError('sin cuota', { resetAt: RESET }));
      await model.quotaWait(12, new AgentQuotaError('sin cuota', { resetAt: '2026-11-15T09:00:00.000Z' }));

      expect((await quotaBlocks()).map((b) => b.unblock.resolveAt)).toEqual(['2026-11-15T09:00:00.000Z']);
      expect(await kinds()).toEqual(['tick:block.opened', 'tick:block.updated']);
    });

    it('waits an hour, as estimated, when nothing said until when', async () => {
      const at = new Date('2026-11-14T12:00:00.000Z');
      vi.useFakeTimers({ now: at, toFake: ['Date'] });

      await model.quotaWait(12, new AgentQuotaError('sin cuota'));
      vi.useRealTimers();

      expect((await quotaBlocks())[0]!.unblock).toMatchObject({ resolveAt: '2026-11-14T13:00:00.000Z', estimated: true });
    });

    it('resolves itself once its reset comes, or before when the account has quota again', async () => {
      await addWork(13, 'in_progress');
      await model.quotaWait(12, new AgentQuotaError('sin cuota', { resetAt: RESET }));
      await new ModelWrites({ db, repo: REPO, source: 'tick' }).quotaWait(13, new AgentQuotaError('sin cuota', { resetAt: '2026-11-15T09:00:00.000Z' }));
      const exhausted = async () => false;
      const back = async () => true;

      const early = await settleQuotaBlocks(db, { source: 'tick', at: new Date('2026-11-14T17:59:59Z') }, exhausted);
      const due = await settleQuotaBlocks(db, { source: 'tick', at: new Date('2026-11-14T18:00:00Z') }, exhausted);
      const returned = await settleQuotaBlocks(db, { source: 'tick', at: new Date('2026-11-14T18:30:00Z') }, back);

      expect([early, due, returned]).toEqual([0, 1, 1]);
      expect(await db.selectFrom('blocks').select('entity_id').where('resolved_at', 'is', null).execute()).toEqual([]);
      expect((await events()).filter((e) => e.kind === 'block.resolved').map((e) => e.payload)).toEqual([
        expect.objectContaining({ reason: 'quota_exhausted', due: true }),
        expect.objectContaining({ reason: 'quota_exhausted', back: true }),
      ]);
    });

    // #1137: its level's model is gone from the account.
    it('waits on the model until another one is chosen for the account, not when its quota comes back', async () => {
      const gone = new AgentQuotaError(
        'gpt-grande ya no está en la cuenta de Codex personal: las tareas de nivel Avanzado esperan a que se elija otro modelo.',
        {
          resetAt: RESET,
          gated: true,
          reason: 'model',
          resource: 'model:codex:personal:gpt-grande',
        },
      );
      await model.quotaWait(12, gone);
      const [block] = await quotaBlocks();

      const quota = await settleQuotaBlocks(db, { source: 'tick', at: new Date('2026-11-14T17:00:00Z') }, async (resource) => !resource.startsWith('model:'));
      const other = await settleModelBlocks(db, { source: 'dashboard' }, 'codex', 'otra');
      const chosen = await settleModelBlocks(db, { source: 'dashboard' }, 'codex', 'personal');

      expect(block).toMatchObject({ detail: gone.message, unblock: { resolveAt: RESET, resource: 'model:codex:personal:gpt-grande' } });
      expect([quota, other, chosen]).toEqual([0, 0, 1]);
      expect(await db.selectFrom('blocks').select('entity_id').where('resolved_at', 'is', null).execute()).toEqual([]);
    });
  });

  describe('the reflection of the labels, by the outbox', () => {
    const reflections = async () =>
      (await db.selectFrom('outbox').select(['operation', 'payload', 'connection_id', 'entity_type', 'entity_id', 'state']).orderBy('id').execute()).map(
        (r) => ({ ...r, payload: r.payload as { ref: { id: string }; reflection: unknown } }),
      );

    it('queues the reflection of each move to the outbox, once, and nothing for a write that changes neither', async () => {
      await model.state(12, 'ready');
      await model.state(12, 'in-progress');
      await model.countAttempt(12);
      await model.state(12, 'in-progress');

      const queued = await reflections();
      expect(queued.map((r) => r.payload.reflection)).toEqual([
        { state: 'ready', blocked: false },
        { state: 'in_progress', blocked: false },
      ]);
      expect(queued[0]).toMatchObject({
        operation: 'issues.reflectState',
        connection_id: conn,
        entity_type: 'work',
        entity_id: work,
        state: 'pending',
        payload: { ref: { connectionId: conn, kind: 'work', id: `${REPO}#12` } },
      });
    });

    it("shows ronin:blocked and takes it off when a person resolves it, but not the quota's block", async () => {
      await model.state(12, 'in-progress');

      await model.blocked(12);
      await model.quotaWait(12, new AgentQuotaError('sin cuota', { resetAt: '2026-11-14T18:00:00.000Z' }));
      await model.unblock(12, null);

      expect((await reflections()).map((r) => r.payload.reflection)).toEqual([
        { state: 'in_progress', blocked: false },
        { state: 'in_progress', blocked: true },
        { state: 'in_progress', blocked: false },
      ]);
    });
  });

  describe('the reflection of the tasks, by the outbox', () => {
    // Without each task's key, its id in the model, and its detail, which have tests of their own.
    const queuedTasks = async () =>
      (await db.selectFrom('outbox').select(['operation', 'payload']).where('operation', '=', 'issues.reflectTasks').orderBy('id').execute()).map((r) =>
        (r.payload as { tasks: TaskView[] }).tasks.map(({ key: _key, body: _body, dependsOn: _dependsOn, ...rest }) => rest),
      );

    it('queues each task with its key and its detail, for a tracker that makes child works of them (#1002)', async () => {
      const shown = new ModelWrites({ db, repo: REPO, source: 'tick', showsTasks: async (id) => id === conn });

      await shown.planTasks(12, [{ title: 'El total con IVA', body: 'Suma el IVA.', dependsOn: [] }]);

      const [row] = await db.selectFrom('outbox').select('payload').where('operation', '=', 'issues.reflectTasks').execute();
      const id = (await db.selectFrom('tasks').select('id').where('work_id', '=', work).executeTakeFirstOrThrow()).id;
      expect((row!.payload as { tasks: TaskView[] }).tasks).toEqual([
        { position: 1, title: 'El total con IVA', state: 'pending', change: null, key: id, body: 'Suma el IVA.', dependsOn: [] },
      ]);
    });

    it('queues the tasks when they change, with their change, and nothing for a write that leaves them alone', async () => {
      const shown = new ModelWrites({ db, repo: REPO, source: 'tick', showsTasks: async (id) => id === conn });
      await db.updateTable('works').set({ state: 'in_progress' }).where('id', '=', work).execute();

      await shown.planTasks(12, titles);
      await shown.countAttempt(12);
      await shown.slicePr(12, 0, pr(40, true));
      await shown.slicePr(12, 0, pr(40, false));
      await shown.sliceMerged(12, 0, 40);

      expect(await queuedTasks()).toEqual([
        [
          { position: 1, title: 'El total con IVA', state: 'pending', change: null },
          { position: 2, title: 'El recibo', state: 'pending', change: null },
        ],
        [
          { position: 1, title: 'El total con IVA', state: 'in_review', change: `${REPO}#40` },
          { position: 2, title: 'El recibo', state: 'pending', change: null },
        ],
        [
          { position: 1, title: 'El total con IVA', state: 'merged', change: `${REPO}#40` },
          { position: 2, title: 'El recibo', state: 'pending', change: null },
        ],
      ]);
    });

    it("queues nothing for a tracker that doesn't show tasks, and a failed lookup doesn't stop the write", async () => {
      const hidden = new ModelWrites({ db, repo: REPO, source: 'tick', showsTasks: async () => false });
      const failing = new ModelWrites({
        db,
        repo: REPO,
        source: 'tick',
        showsTasks: async () => {
          throw new Error('sin la conexión');
        },
      });

      await hidden.planTasks(12, titles);
      await failing.planTasks(12, ['Otro']);

      expect(await queuedTasks()).toEqual([]);
      expect((await tasks()).map((t) => t.title)).toEqual(['Otro']);
    });
  });

  it('refuses a work the model does not have', async () => {
    await expect(model.state(99, 'in-progress')).rejects.toThrow('no está en el modelo');

    expect(await kinds()).toEqual([]);
  });
});
