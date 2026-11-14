import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import { AgentQuotaError } from '@platform/agents/errors.js';
import { repoAccount, repoAgentResource } from '@platform/agents/repo-agent.js';
import { DoubleWrite, doubleWrite, forgetImports } from './double-write.js';
import { settleQuotaBlocks } from './quota-blocks.js';

const blocks = vi.hoisted(() => ({ value: {} as Record<string, { reason: string; url: string; at: string; prUrl?: string }> }));
vi.mock('@platform/state/local-state.js', () => ({ getBlocks: async () => blocks.value }));

// The double write (#501, §8 step 2) against a real Postgres: what each of
// the tick's writes leaves in the model, through the core.
describe.skipIf(!TEST_DATABASE_URL)('the double write', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let conn: string;
  let project: string;
  let work: string;
  let imports: string[];
  let model: DoubleWrite;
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

    forgetImports();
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
    imports = [];
    model = new DoubleWrite({ db, repo: REPO, source: 'tick', importRepo: async (repo) => void imports.push(repo) });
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
  const slices = [
    { index: 0, title: 'El total con IVA', checked: false, prNumber: null },
    { index: 1, title: 'El recibo', checked: false, prNumber: null },
  ];
  const pr = (number: number, draft = false) => ({
    number,
    url: `https://github.com/${REPO}/pull/${number}`,
    branch: `ronin/12/slice-${number}`,
    draft,
    headSha: 'abc',
  });

  it('moves the work with the state label, through the core, as the tick', async () => {
    await model.state(12, 'ready');
    await model.state(12, 'in-progress');

    expect((await workRow()).state).toBe('in_progress');
    expect(await kinds()).toEqual(['tick:work.state', 'tick:work.state']);
  });

  it('creates the tasks of the checklist once, and a new title follows', async () => {
    await model.tasks(12, async () => slices);
    await model.tasks(12, async () => [{ ...slices[0]!, title: 'El total con IVA incluido' }, slices[1]!]);

    expect(await tasks()).toEqual([
      { position: 1, title: 'El total con IVA incluido', state: 'pending', change_id: null },
      { position: 2, title: 'El recibo', state: 'pending', change_id: null },
    ]);
    expect(await kinds()).toEqual(['tick:task.created', 'tick:task.created', 'tick:task.updated']);
  });

  it("a slice's PR creates its change and puts the task in review; the work is in review once nothing is in draft", async () => {
    await db.updateTable('works').set({ state: 'in_progress' }).where('id', '=', work).execute();
    await model.tasks(12, async () => [slices[0]!]);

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

  it('a merged slice merges its change and its task, and the done label finishes the work', async () => {
    await db.updateTable('works').set({ state: 'in_progress' }).where('id', '=', work).execute();
    await model.tasks(12, async () => [slices[0]!]);
    await model.slicePr(12, 0, pr(40));

    await model.sliceMerged(12, 0, 40);
    await model.state(12, 'done');

    expect((await db.selectFrom('changes').select('state').executeTakeFirstOrThrow()).state).toBe('merged');
    expect((await tasks())[0]!.state).toBe('merged');
    expect((await workRow()).state).toBe('done');
  });

  it("writes a move the core wouldn't make as model.mismatch, without failing", async () => {
    await model.state(12, 'done');

    expect((await workRow()).state).toBe('new');
    const mismatch = await db.selectFrom('events').select(['entity_id', 'payload']).where('kind', '=', 'model.mismatch').execute();
    expect(mismatch).toEqual([{ entity_id: work, payload: { thing: 'work', from: 'new', to: 'done' } }]);
  });

  it('keeps the attempts and the runner that holds the issue', async () => {
    await model.attempts(12, 2);
    await model.runner(12, 'servidor');
    await model.runner(12, 'servidor');

    const held = await workRow();
    await model.runner(12, null);

    expect(held).toMatchObject({ attempts: 2, runner_id: 'servidor' });
    expect((await workRow()).runner_id).toBeNull();
    expect(await kinds()).toEqual(['tick:work.attempts', 'tick:work.runner', 'tick:work.runner']);
  });

  it("keeps the attempts of a slice's PR on its change", async () => {
    await db.updateTable('works').set({ state: 'in_progress' }).where('id', '=', work).execute();
    await model.tasks(12, async () => [slices[0]!]);
    await model.slicePr(12, 0, pr(40));

    await model.changeAttempts(12, 40, 2);
    await model.changeAttempts(12, 40, 2);
    await model.changeAttempts(12, 41, 1);

    expect((await db.selectFrom('changes').select('attempts').executeTakeFirstOrThrow()).attempts).toBe(2);
    expect((await kinds()).filter((k) => k.endsWith('change.attempts'))).toEqual(['tick:change.attempts']);
  });

  it('opens the block of ronin:blocked as the import does, and a person resolves it', async () => {
    const ana = (await db.insertInto('users').values({ name: 'Ana' }).returning('id').executeTakeFirstOrThrow()).id;
    await db.insertInto('identity_accounts').values({ user_id: ana, integration: 'github', external_id: '7', login: 'Ana' }).execute();
    blocks.value = { '12': { reason: 'El checklist está vacío', url: `https://github.com/${REPO}/issues/12`, at: '2026-11-13T12:00:00.000Z' } };

    await model.blocked(12);
    const open = await db.selectFrom('blocks').select(['reason', 'detail', 'unblock']).where('resolved_at', 'is', null).execute();
    await new DoubleWrite({ db, repo: REPO, source: 'dashboard' }).unblock(12, 'ana');

    expect(open).toEqual([{ reason: 'labeled', detail: 'El checklist está vacío', unblock: { source: 'repo_state', at: '2026-11-13T12:00:00.000Z' } }]);
    const resolved = await db.selectFrom('blocks').select(['resolved_by_user_id']).executeTakeFirstOrThrow();
    expect(resolved.resolved_by_user_id).toBe(ana);
    expect(await kinds()).toEqual(['tick:block.opened', 'dashboard:block.resolved']);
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
      await new DoubleWrite({ db, repo: REPO, source: 'tick' }).quotaWait(13, new AgentQuotaError('sin cuota', { resetAt: '2026-11-15T09:00:00.000Z' }));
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
  });

  describe('with the labels as the reflection of the model (reflect)', () => {
    const reflections = async () =>
      (await db.selectFrom('outbox').select(['operation', 'payload', 'connection_id', 'entity_type', 'entity_id', 'state']).orderBy('id').execute()).map(
        (r) => ({ ...r, payload: r.payload as { ref: { id: string }; reflection: unknown } }),
      );
    let reflecting: DoubleWrite;

    beforeEach(() => {
      reflecting = new DoubleWrite({ db, repo: REPO, source: 'tick', reflect: true });
    });

    it('queues the reflection of each move to the outbox, once, and nothing for a write that changes neither', async () => {
      await reflecting.state(12, 'ready');
      await reflecting.state(12, 'in-progress');
      await reflecting.attempts(12, 1);
      await reflecting.state(12, 'in-progress');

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
      await reflecting.state(12, 'in-progress');

      await reflecting.blocked(12);
      await reflecting.quotaWait(12, new AgentQuotaError('sin cuota', { resetAt: '2026-11-14T18:00:00.000Z' }));
      await reflecting.unblock(12, null);

      expect((await reflections()).map((r) => r.payload.reflection)).toEqual([
        { state: 'in_progress', blocked: false },
        { state: 'in_progress', blocked: true },
        { state: 'in_progress', blocked: false },
      ]);
    });

    it('says whether it wrote: a work the model does not have is not written', async () => {
      const written = await reflecting.state(12, 'ready');

      const missing = await reflecting.state(99, 'ready');

      expect([written, missing]).toEqual([true, false]);
    });
  });

  it('imports the repo once when the model does not have the work yet, and writes nothing without it', async () => {
    await model.state(99, 'in-progress');
    await model.state(98, 'in-progress');

    expect(imports).toEqual([REPO]);
    expect(await kinds()).toEqual([]);
  });

  it('writes the work the import just brought', async () => {
    const late = new DoubleWrite({ db, repo: REPO, source: 'tick', importRepo: async () => void (await addWork(99, 'ready')) });

    await late.state(99, 'in-progress');

    expect(await kinds()).toEqual(['tick:work.state']);
  });

  it('does nothing outside a repo with the double write on', async () => {
    const off = doubleWrite();

    await off.state(12, 'in-progress');

    expect((await workRow()).state).toBe('new');
  });
});
