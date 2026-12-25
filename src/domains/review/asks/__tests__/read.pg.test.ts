import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useTestDb } from '@platform/db/use-test-db.js';
import { TEST_DATABASE_URL } from '@platform/db/testing.js';
import { fakeRepo, openPr, PERSON, threadOn, type FakePr } from '@domains/review/__tests__/code-fake.js';

// The agent, the repo's checkout and the code host: everything outside the database.
const mocks = vi.hoisted(() => ({ runAgentTask: vi.fn(), codeOf: vi.fn(), launchWorker: vi.fn(), quotaOut: vi.fn(), files: new Map<string, string>() }));
vi.mock('@platform/agents/agent-task.js', () => ({ runAgentTask: mocks.runAgentTask }));
vi.mock('@platform/agents/repo-context.js', () => ({
  activeRepo: () => ({ productRepo: 'northwind/shoppingcart', productRepoPath: '/repos/shared', worktreeBasePath: '/worktrees' }),
}));
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: mocks.codeOf }));
vi.mock('@platform/workers/worker-launch.js', () => ({ launchWorker: mocks.launchWorker }));
vi.mock('@platform/git/worktree.js', () => ({ removeWorktreeDir: async () => {} }));
vi.mock('@platform/quotas/gate.js', () => ({ repoQuotaOut: mocks.quotaOut, isQuotaWait: (e: unknown) => (e as Error).message === 'sin cuota' }));
vi.mock('@platform/host/host.js', () => ({
  host: () => ({
    exec: async () => ({ stdout: '', stderr: '' }),
    fs: { exists: async () => false, rm: async () => {}, mkdir: async () => {}, readFile: async (path: string) => mocks.files.get(path) },
  }),
}));

const { config } = await import('@platform/config/config.js');
const { readPending, sweepAsks } = await import('../read.js');
const { readAsks } = await import('../store.js');

const REPO = 'northwind/shoppingcart';
const LONG_AGO = new Date('2026-01-01T00:00:00Z');

describe.skipIf(!TEST_DATABASE_URL)('what people asked on a merged PR (#1341)', () => {
  const db = useTestDb(['review_asks', 'work_outcomes', 'pr_changes', 'commands', 'pr_findings']);
  let repo: ReturnType<typeof fakeRepo>;
  let pr: FakePr;

  beforeEach(async () => {
    vi.clearAllMocks();
    Object.assign(config, { metricsEnabled: true });
    mocks.files.clear();
    mocks.quotaOut.mockResolvedValue(false);
    repo = fakeRepo();
    mocks.codeOf.mockResolvedValue(repo);
    pr = await openPr(repo, 'ronin/12', { author: null });
  });

  // As develop notes a merge (autonomy/outcomes.ts); null, one from before this.
  const merged = (number: number, { at = '2026-12-20T10:00:00.000Z', state = 'pending' as string | null } = {}) =>
    db()
      .insertInto('work_outcomes')
      .values({ repo: REPO, pr: number, source: 'issue', actual_scope: 'A1', reasons: '[]', files: 1, merged_at: at, asks_state: state })
      .execute();
  const asked = (request: string, status = 'sent') =>
    db().insertInto('pr_changes').values({ repo: REPO, pr: pr.number, head_sha: 'a1', request, status, asked_by: 'ana-dev' }).execute();
  const answers = (asks: unknown[]) =>
    mocks.runAgentTask.mockImplementation(async () => {
      mocks.files.set(`/worktrees/review-asks-${pr.number}-out/asks.json`, JSON.stringify({ asks }));
    });
  const stateOf = async (number: number) =>
    (await db().selectFrom('work_outcomes').select('asks_state').where('pr', '=', number).executeTakeFirstOrThrow()).asks_state;

  it('keeps what the agent says of each, from the dashboard and from the PR', async () => {
    await merged(pr.number);
    await threadOn(repo, pr, 'El total no se actualiza', PERSON);
    await asked('Prefiero el botón azul');
    await asked('Esto no hacía falta', 'nothing');
    answers([
      { n: 1, kind: 'code', title: 'El total no se actualiza' },
      { n: 2, kind: 'other' },
    ]);

    await readPending(db());

    const { prompt } = await mocks.runAgentTask.mock.calls[0][0].prepare();
    expect(prompt).toContain('El total no se actualiza');
    expect(prompt).toContain('Prefiero el botón azul');
    expect(prompt).not.toContain('Esto no hacía falta');
    expect(await readAsks(db(), [REPO], LONG_AGO)).toEqual({
      started: true,
      prs: 1,
      asks: [
        { repo: REPO, pr: pr.number, kind: 'code', title: 'El total no se actualiza' },
        { repo: REPO, pr: pr.number, kind: 'other', title: '' },
      ],
    });
  });

  it('takes no agent for a PR nobody asked anything of', async () => {
    await merged(pr.number);

    await readPending(db());

    expect(mocks.runAgentTask).not.toHaveBeenCalled();
    expect(await readAsks(db(), [REPO], LONG_AGO)).toEqual({ started: true, prs: 1, asks: [] });
  });

  it('waits for the next pass without quota, and leaves out one that fails', async () => {
    await merged(pr.number);
    await asked('El total no se actualiza');
    mocks.runAgentTask.mockRejectedValueOnce(new Error('sin cuota')).mockRejectedValueOnce(new Error('se cortó'));

    await readPending(db());
    const waiting = await stateOf(pr.number);
    await readPending(db());

    expect(waiting).toBe('pending');
    expect(await stateOf(pr.number)).toBe('failed');
    expect((await readAsks(db(), [REPO], LONG_AGO)).prs).toBe(0);
  });

  it('leaves alone one merged before this', async () => {
    await merged(pr.number, { state: null });

    await sweepAsks(db());

    expect(await stateOf(pr.number)).toBeNull();
    expect(mocks.launchWorker).not.toHaveBeenCalled();
  });

  it('launches one worker for the repo while there are some to read and quota', async () => {
    await merged(pr.number);
    await merged(pr.number + 1);
    mocks.quotaOut.mockResolvedValueOnce(true);

    await sweepAsks(db());
    const without = mocks.launchWorker.mock.calls.length;
    await sweepAsks(db());

    expect(without).toBe(0);
    expect(mocks.launchWorker.mock.calls).toEqual([['domains/review/asks/worker', { repo: REPO }]]);
  });

  it('launches none with Métricas off', async () => {
    await merged(pr.number);
    Object.assign(config, { metricsEnabled: false });

    await sweepAsks(db());

    expect(mocks.launchWorker).not.toHaveBeenCalled();
  });

  it('counts only the PRs merged in the period', async () => {
    await merged(pr.number, { at: '2026-10-01T00:00:00.000Z' });
    await readPending(db());

    const read = await readAsks(db(), [REPO], new Date('2026-12-01T00:00:00Z'));

    expect(read).toEqual({ started: true, prs: 0, asks: [] });
  });
});
