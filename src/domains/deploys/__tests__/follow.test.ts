import { beforeEach, describe, expect, it, vi } from 'vitest';

const listTagRuns = vi.fn();
const getPullRequestStatus = vi.fn(async (..._args: unknown[]) => ({ body: '' }));
vi.mock('@platform/github/github.js', () => ({
  listTagRuns: (...args: unknown[]) => listTagRuns(...args),
  getPullRequestStatus: (...args: unknown[]) => getPullRequestStatus(...args),
}));
const recordFoundReleases = vi.fn(async (..._args: unknown[]) => 0);
vi.mock('../deploy.js', () => ({ recordFoundReleases: (...args: unknown[]) => recordFoundReleases(...args) }));

const requests = new Map<number, Record<string, unknown>>();
vi.mock('@domains/portal/requests.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@domains/portal/requests.js')>()),
  updateRequest: async (n: number, fn: (r: Record<string, unknown>) => unknown) => fn(requests.get(n)!),
  listRequests: async () => [...requests.values()],
}));
// The announcement (deploys/novedades/announce.ts, #462), with its claim: what's
// checked here is that each deploy is announced once.
const announced: string[] = [];
const announceUpdate = vi.fn(async (r: DeployRecord) => {
  if (r.state === 'deployed' && !r.prerelease && (await claimNotice(r))) announced.push(r.tag);
});
vi.mock('@domains/deploys/novedades/announce.js', () => ({ announceUpdate: (r: DeployRecord) => announceUpdate(r) }));

import { withActiveRepo } from '@platform/agents/repo-context.js';
import type { WorkflowRun } from '@platform/github/github.js';
import { checkDeploy, deployState, followDeploys, followSoon, NO_RUNS_AFTER_MS, RERUN_WINDOW_MS } from '../follow.js';
import { addDeploy, claimNotice, listDeploys } from '../store.js';
import type { DeployRecord } from '../types.js';
import { useTestDb } from '@platform/db/use-test-db.js';

// The portal, the meetings, the deploys and the sessions are in the database (#831).
useTestDb([
  'portal_requests',
  'portal_users',
  'meetings',
  'deploys',
  'portal_updates',
  'dashboard_sessions',
  'quotas',
  'repo_state',
  'locks',
  'lock_waits',
  'runs',
  'settings_log',
]);

const run = (status: string, conclusion = '', sha = 'abc'): WorkflowRun => ({
  databaseId: 1,
  workflowName: 'Deploy',
  status,
  conclusion,
  event: 'push',
  url: 'https://github.com/acme/app/actions/runs/1',
  headSha: sha,
});
const AT = '2026-10-18T12:00:00Z';
const record = (over: Partial<DeployRecord> = {}): DeployRecord => ({
  repo: 'acme/app',
  tag: 'v1.0.1',
  prerelease: false,
  mode: 'pick',
  base: 'v1.0.0',
  sha: 'abc',
  url: '',
  changes: [{ pr: 3, subject: 'fix (#3)' }],
  pedidos: [7],
  by: 'persona',
  at: AT,
  state: 'running',
  ...over,
});
const inRepo = <T>(fn: () => Promise<T>) => withActiveRepo({ productRepo: 'acme/app', productRepoPath: '/nope' }, fn);
const follow = (now = Date.parse(AT) + 10 * 60_000) => inRepo(() => followDeploys(now));

beforeEach(async () => {
  vi.clearAllMocks();
  requests.clear();
  requests.set(7, { number: 7, userId: 'u1', repo: 'acme/app', status: 'done', title: 'El total más visible', events: [] });
  announced.length = 0;
});

describe('deployState', () => {
  it('waits while a run goes or none showed up yet, and gives up on runs after a while', () => {
    expect(deployState([], 60_000)).toBe('running');
    expect(deployState([], NO_RUNS_AFTER_MS + 1)).toBe('unknown');
    expect(deployState([run('completed', 'success'), run('in_progress')], 0)).toBe('running');
    expect(deployState([run('completed', 'success'), run('completed', 'skipped')], 0)).toBe('deployed');
    expect(deployState([run('completed', 'success'), run('completed', 'failure')], 0)).toBe('failed');
  });
});

describe('followDeploys', () => {
  it('tells the requests of a deployed release, and their people', async () => {
    await addDeploy(record());
    listTagRuns.mockResolvedValue([run('completed', 'success'), run('completed', 'failure', 'otro-sha')]);
    await follow();
    expect(listTagRuns).toHaveBeenCalledWith('v1.0.1');
    expect((await listDeploys())[0]).toMatchObject({ state: 'deployed', runs: [{ name: 'Deploy', conclusion: 'success' }] });
    const request = requests.get(7)!;
    expect(request.events).toEqual([expect.objectContaining({ kind: 'deploy', tag: 'v1.0.1', state: 'deployed', prerelease: false })]);
    expect(request.deployed).toMatchObject({ tag: 'v1.0.1' });
    expect(announced).toEqual(['v1.0.1']);
  });

  it('notes every request it carried, and announces the update once', async () => {
    requests.set(8, { number: 8, userId: 'u1', title: 'Otro botón', events: [] });
    requests.set(9, { number: 9, userId: 'u2', title: 'Un reporte nuevo', events: [] });
    await addDeploy(record({ pedidos: [7, 8, 9] }));
    listTagRuns.mockResolvedValue([run('completed', 'success')]);
    await follow();
    expect(announced).toEqual(['v1.0.1']);
    for (const n of [7, 8, 9]) expect(requests.get(n)!.events).toEqual([expect.objectContaining({ kind: 'deploy', state: 'deployed' })]);
  });

  it('notes a pre-release on its requests without mailing anyone', async () => {
    await addDeploy(record({ prerelease: true }));
    listTagRuns.mockResolvedValue([run('completed', 'success')]);
    await follow();
    expect(requests.get(7)!.events).toEqual([expect.objectContaining({ state: 'deployed', prerelease: true })]);
    expect(requests.get(7)!.deployed).toBeUndefined();
    expect(announced).toEqual([]);
  });

  it('notes a failed one, and mails nobody', async () => {
    await addDeploy(record());
    listTagRuns.mockResolvedValue([run('completed', 'failure')]);
    await follow();
    expect((await listDeploys())[0].state).toBe('failed');
    expect(requests.get(7)!.events).toEqual([expect.objectContaining({ state: 'failed' })]);
    expect(announced).toEqual([]);
  });

  it('leaves a running one, and drops one no run showed up for', async () => {
    await addDeploy(record());
    await addDeploy(record({ tag: 'v1.0.2', at: '2026-10-18T08:00:00Z' }));
    listTagRuns.mockImplementation(async (tag: string) => (tag === 'v1.0.1' ? [run('in_progress')] : []));
    await follow();
    expect(Object.fromEntries((await listDeploys()).map((d) => [d.tag, d.state]))).toEqual({ 'v1.0.1': 'running', 'v1.0.2': 'unknown' });
    expect(requests.get(7)!.events).toEqual([]);
  });

  it('follows a failed one re-run on GitHub: going again, then deployed', async () => {
    await addDeploy(record({ state: 'failed', endedAt: AT, runs: [{ name: 'Deploy', conclusion: 'failure', url: '' }] }));
    listTagRuns.mockResolvedValue([run('completed', 'failure')]);
    await follow();
    expect((await listDeploys())[0].state).toBe('failed');
    expect(requests.get(7)!.events).toEqual([]);
    listTagRuns.mockResolvedValue([run('in_progress')]);
    await follow();
    const again = (await listDeploys())[0];
    expect(again.state).toBe('running');
    expect(again.endedAt).toBeUndefined();
    listTagRuns.mockResolvedValue([run('completed', 'success')]);
    await follow();
    expect((await listDeploys())[0]).toMatchObject({ state: 'deployed', runs: [{ conclusion: 'success' }] });
    expect(requests.get(7)!.events).toEqual([expect.objectContaining({ state: 'deployed' })]);
    expect(announced).toEqual(['v1.0.1']);
  });

  it('stops looking at a failed one once GitHub no longer re-runs it', async () => {
    await addDeploy(record({ state: 'failed', endedAt: AT }));
    await follow(Date.parse(AT) + RERUN_WINDOW_MS + 1);
    expect(listTagRuns).not.toHaveBeenCalled();
  });

  it('only follows the active repo', async () => {
    await addDeploy(record({ repo: 'otro/repo' }));
    await follow();
    expect(listTagRuns).not.toHaveBeenCalled();
  });
});

describe('following a deploy to the end (#462)', () => {
  it('looks for releases made outside ronin before following', async () => {
    await follow();
    expect(recordFoundReleases).toHaveBeenCalled();
  });

  it('tells its people once, even when the follower and the tick see it end at the same time', async () => {
    await addDeploy(record());
    listTagRuns.mockResolvedValue([run('completed', 'success')]);
    const [first] = await listDeploys();
    await inRepo(() => Promise.all([checkDeploy(first), checkDeploy(first), followDeploys(Date.parse(AT) + 10 * 60_000)]));
    expect(announced).toEqual(['v1.0.1']);
    expect(requests.get(7)!.events).toHaveLength(1);
  });

  it('is followed right away after publishing, until its workflow ends', async () => {
    await addDeploy(record());
    listTagRuns
      .mockResolvedValueOnce([run('in_progress')])
      .mockResolvedValueOnce([run('in_progress')])
      .mockResolvedValue([run('completed', 'success')]);
    const waits: number[] = [];
    await inRepo(async () =>
      followSoon((await listDeploys())[0], {
        everyMs: 5,
        wait: async (ms) => {
          waits.push(ms);
        },
      }),
    );
    expect(listTagRuns).toHaveBeenCalledTimes(3);
    expect(waits).toEqual([5, 5, 5]);
    expect((await listDeploys())[0].state).toBe('deployed');
    expect(announced).toEqual(['v1.0.1']);
  });

  it('gives up after a while and leaves it to the tick', async () => {
    await addDeploy(record());
    listTagRuns.mockResolvedValue([run('in_progress')]);
    await inRepo(async () => followSoon((await listDeploys())[0], { forMs: 0 }));
    expect(listTagRuns).not.toHaveBeenCalled();
    expect((await listDeploys())[0].state).toBe('running');
  });

  it('tells a big request once the release carries its finished work: a slice of its issue, or the PR that closed it', async () => {
    requests.set(20, { number: 20, userId: 'u1', repo: 'acme/app', status: 'resolved', issue: { number: 40 }, title: 'Un tablero de ventas', events: [] });
    requests.set(21, { number: 21, userId: 'u1', repo: 'acme/app', status: 'resolved', issue: { number: 41 }, title: 'Exportar a Excel', events: [] });
    // Still open, already live, or another repo's: not yet, not again, not here.
    requests.set(22, { number: 22, userId: 'u1', repo: 'acme/app', status: 'big', issue: { number: 42 }, title: 'Abierto', events: [] });
    requests.set(23, {
      number: 23,
      userId: 'u1',
      repo: 'acme/app',
      status: 'resolved',
      issue: { number: 43 },
      deployed: { tag: 'v0.9', at: AT },
      title: 'Ya salió',
      events: [],
    });
    requests.set(24, { number: 24, userId: 'u1', repo: 'otro/repo', status: 'resolved', issue: { number: 40 }, title: 'De otro repo', events: [] });
    getPullRequestStatus.mockImplementation(async (pr: unknown) => ({
      body: ({ 4: 'Parte de #40\n\nLa última slice.', 5: 'Closes #41', 6: 'Parte de #42 y Parte de #43' } as Record<string, string>)[String(pr)] ?? '',
    }));
    await addDeploy(
      record({
        pedidos: [],
        changes: [
          { pr: 4, subject: 'a (#4)' },
          { pr: 5, subject: 'b (#5)' },
          { pr: 6, subject: 'c (#6)' },
        ],
      }),
    );
    listTagRuns.mockResolvedValue([run('completed', 'success')]);
    await follow();
    for (const n of [20, 21]) expect(requests.get(n)!.deployed, `P-${n}`).toMatchObject({ tag: 'v1.0.1' });
    for (const n of [22, 24]) expect(requests.get(n)!.events, `P-${n}`).toEqual([]);
    expect(requests.get(23)!.deployed).toEqual({ tag: 'v0.9', at: AT });
    expect(announced).toEqual(['v1.0.1']);
  });

  it('reads no PR when no big request is waiting', async () => {
    await addDeploy(record());
    listTagRuns.mockResolvedValue([run('completed', 'success')]);
    await follow();
    expect(getPullRequestStatus).not.toHaveBeenCalled();
  });
});

describe('announcing an update that waits for its entry (#462)', () => {
  it('tries again at each pass while it is live and not announced, for a day', async () => {
    await addDeploy(record({ state: 'deployed', endedAt: AT }));
    await addDeploy(record({ tag: 'v0.9.0', state: 'deployed', endedAt: '2026-10-16T12:00:00Z' }));
    await addDeploy(record({ tag: 'v0.9.1', state: 'deployed', endedAt: AT, prerelease: true }));
    await follow();
    expect(announceUpdate).toHaveBeenCalledTimes(1);
    expect(announced).toEqual(['v1.0.1']);
    await follow();
    expect(announceUpdate).toHaveBeenCalledTimes(1);
  });
});
