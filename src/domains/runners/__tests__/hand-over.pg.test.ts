import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@platform/db/db.js';
import { TEST_DATABASE_URL, testDb } from '@platform/db/testing.js';
import type { RemoteLaunch } from '@platform/runners/protocol.js';

const opened = vi.hoisted(() => ({ claude: 'sk-claude' as string | null, gateway: null as object | null }));
vi.mock('@platform/config/repos.js', async (original) => ({
  ...(await original<object>()),
  loadRepos: async () => [{ productRepo: 'northwind/shoppingcart', productRepoPath: '/nowhere' }],
}));
vi.mock('@platform/integrations/github/runner-token.js', () => ({ runnerGithubToken: async () => ({ git: 'gh-lee', agent: 'gh-lee' }) }));
vi.mock('@platform/claude/claude-tokens.js', () => ({ claudeAccountToken: async () => opened.claude, claudeGatewayOf: async () => opened.gateway }));

const { addEvents, assignRun, endRun, runNews } = await import('@platform/runners/runs.js');
const { handOver } = await import('../hand-over.js');
const { addRunner, joinRunner, listRunners, machineOf } = await import('../store.js');

const MACHINE = { cores: 4, cpu: 0, memUsedBytes: 0, memTotalBytes: 1, diskFreeBytes: 1 };
const launch = (runId: string): RemoteLaunch => ({
  runId,
  label: `review-pr ${runId}`,
  repo: 'northwind/shoppingcart',
  cloneUrl: 'https://github.com/northwind/shoppingcart.git',
  sha: 'a'.repeat(40),
  strip: [],
  account: 'default',
  prompt: 'p',
  plugins: true,
  noTools: false,
  timeoutMs: 1_000,
  files: [],
});

describe.skipIf(!TEST_DATABASE_URL)('handing a run over to a runner', () => {
  let db: Db;
  let drop: () => Promise<void>;
  let shop: string;
  let other: string;

  const join = async (workspace: string, name: string, slots = 1) => {
    const { code } = await addRunner(db, workspace, { name, slots }, 'ana');

    return (await machineOf(db, (await joinRunner(db, code, MACHINE)).secret))!;
  };

  beforeAll(async () => {
    ({ db, drop } = await testDb());
  });
  afterAll(async () => drop());

  beforeEach(async () => {
    Object.assign(opened, { claude: 'sk-claude', gateway: null });
    for (const table of ['runners', 'projects', 'workspaces'] as const) await db.deleteFrom(table).execute();
    const rows = await db
      .insertInto('workspaces')
      .values([
        { slug: 'tienda', name: 'Tienda', issues_scope: '{}' },
        { slug: 'otro', name: 'Otro', issues_scope: '{}' },
      ])
      .returning('id')
      .execute();
    [shop, other] = rows.map((row) => row.id);
    await db
      .insertInto('projects')
      .values({ workspace_id: shop, repo: 'northwind/shoppingcart' } as never)
      .execute();
  });

  it('gives it once, with its credentials, which the database never has', async () => {
    const machine = await join(shop, 'taller');
    await assignRun(db, launch('r1'));
    const waiting = await db.selectFrom('runner_runs').selectAll().execute();

    const run = await handOver(db, machine);
    const again = await handOver(db, machine);

    expect(run).toMatchObject({ runId: 'r1', credentials: { git: 'gh-lee', agentGithub: 'gh-lee', claude: { token: 'sk-claude' } } });
    expect(again).toBeNull();
    expect(JSON.stringify([waiting, await db.selectFrom('runner_runs').selectAll().execute()])).not.toMatch(/gh-lee|sk-claude/);
    expect((await listRunners(db, shop))[0].running).toEqual(['review-pr r1']);
  });

  it("never goes to another workspace's runner, not even when the repo moves meanwhile", async () => {
    const stranger = await join(other, 'ajeno');
    const none = await assignRun(db, launch('r1'));
    const own = await join(shop, 'taller');
    await assignRun(db, launch('r2'));
    await db.updateTable('projects').set({ workspace_id: other }).execute();

    const taken = [await handOver(db, stranger), await handOver(db, own)];

    expect(none).toBeNull();
    expect(taken).toEqual([null, null]);
  });

  it('takes no word on a run from a runner that does not have it', async () => {
    const machine = await join(shop, 'taller');
    const same = await join(shop, 'otra');
    await assignRun(db, launch('r1'));
    await handOver(db, machine);
    await handOver(db, same);
    const { id, runner_id } = await db.selectFrom('runner_runs').selectAll().executeTakeFirstOrThrow();
    const stranger = [machine.id, same.id].find((m) => m !== runner_id)!;

    const said = await addEvents(db, stranger, id, [{ type: 'step', step: { kind: 'text', text: 'x' } }]);
    const ended = await endRun(db, stranger, id, { outcome: { kind: 'succeeded', output: 'x' }, files: [] });

    expect([said, ended]).toEqual([null, false]);
  });

  it('fills the free slots, the freest runner first, and no more', async () => {
    await join(shop, 'chico', 1);
    await join(shop, 'grande', 2);

    const taken = [];
    for (const id of ['r1', 'r2', 'r3', 'r4']) taken.push((await assignRun(db, launch(id)))?.runner ?? null);

    expect(taken[0]).toBe('grande');
    expect(taken.slice(1, 3).sort()).toEqual(['chico', 'grande']);
    expect(taken[3]).toBeNull();
  });

  it('frees the slot of a run nobody waits for', async () => {
    const machine = await join(shop, 'taller');
    await assignRun(db, launch('r1'));
    const { id } = (await handOver(db, machine))!;
    await db
      .updateTable('runner_runs')
      .set({ waited_at: new Date(Date.now() - 120_000).toISOString() })
      .execute();

    const said = await addEvents(db, machine.id, id, []);
    const next = await assignRun(db, launch('r2'));

    expect(said).toBeNull();
    expect(next?.runner).toBe('taller');
  });

  it('ends as one the runner could not start when its credentials do not open', async () => {
    opened.claude = null;
    const machine = await join(shop, 'taller');
    const { id } = (await assignRun(db, launch('r1')))!;

    const run = await handOver(db, machine);

    expect(run).toBeNull();
    expect((await runNews(db, id, '0', false))?.ended?.outcome.kind).toBe('unable');
  });
});
