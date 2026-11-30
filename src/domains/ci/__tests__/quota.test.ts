import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withActiveRepo } from '@platform/agents/repo-context.js';

vi.mock('@platform/logger.js', () => ({ log: { info: vi.fn(), error: vi.fn() } }));
type Call = { path: string; method: string; body?: unknown };
const calls: Call[] = [];
let github: (call: Call) => { status: number; body?: unknown };
vi.mock('@platform/github/rest.js', () => ({
  githubFetch: async (path: string, req: { method?: string; body?: unknown } = {}) => {
    const call = { path, method: req.method ?? 'GET', ...(req.body !== undefined ? { body: req.body } : {}) };
    calls.push(call);
    const { status, body } = github(call);
    return new Response(body === undefined ? null : JSON.stringify(body), { status });
  },
}));
const { followCiQuota } = await import('../quota.js');
const { getCiHosting } = await import('@platform/state/local-state.js');
const { quotaFor } = await import('@platform/quotas/quotas.js');
const { actionsQuotaKey } = await import('@platform/integrations/github/quota.js');

const REPO = 'acme/app';
const inRepo = <T>(fn: () => Promise<T>) => withActiveRepo({ productRepo: REPO, productRepoPath: '/nope' }, fn);
const OUT = 'The job was not started because recent account payments have failed or your spending limit needs to be increased.';

// What GitHub says: run 7 failed for the minutes, run 8 for a real test.
function actions(call: Call): { status: number; body?: unknown } {
  if (call.path.startsWith(`/repos/${REPO}/actions/runs?`))
    return {
      status: 200,
      body: {
        workflow_runs: [
          { id: 7, run_attempt: 1, name: 'CI' },
          { id: 8, run_attempt: 1, name: 'CI' },
        ],
      },
    };
  if (call.path === `/repos/${REPO}/actions/runs/7/attempts/1/jobs`) return { status: 200, body: { jobs: [{ id: 70, conclusion: 'failure', steps: [] }] } };
  if (call.path === `/repos/${REPO}/actions/runs/8/attempts/1/jobs`)
    return { status: 200, body: { jobs: [{ id: 80, conclusion: 'failure', steps: [{ name: 'Test' }] }] } };
  if (call.path === `/repos/${REPO}/check-runs/70/annotations`) return { status: 200, body: [{ message: OUT }] };
  if (call.path.includes('/actions/variables/CI_RUNNER') && call.method === 'PATCH') return { status: 404 };
  if (call.path.endsWith('/actions/variables') && call.method === 'POST') return { status: 201 };
  if (call.path.includes('/actions/variables/CI_RUNNER') && call.method === 'DELETE') return { status: 204 };
  if (call.path.endsWith('/rerun-failed-jobs')) return { status: 201 };
  return { status: 404 };
}

let turns: string;
beforeEach(async () => {
  turns = await mkdtemp(join(tmpdir(), 'ci-turns-'));
  process.env.CI_TURNS_DIR = turns;
  await writeFile(join(turns, 'runners.json'), JSON.stringify([{ repo: 'Acme/App', label: 'ronin' }]));
  calls.length = 0;
  github = actions;
});
afterEach(async () => {
  delete process.env.CI_TURNS_DIR;
  await rm(turns, { recursive: true, force: true });
});

const writes = () => calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path}`);

describe('a repo out of Actions minutes (#474)', () => {
  it('moves its CI to ronin and runs again what failed for the minutes; nothing else', async () => {
    await inRepo(() => followCiQuota(new Date('2026-10-25T12:00:00Z')));
    expect(writes()).toEqual([
      `PATCH /repos/${REPO}/actions/variables/CI_RUNNER`,
      `POST /repos/${REPO}/actions/variables`,
      `POST /repos/${REPO}/actions/runs/7/rerun-failed-jobs`,
    ]);
    expect(calls.find((c) => c.method === 'POST' && c.path.endsWith('/variables'))?.body).toEqual({ name: 'CI_RUNNER', value: 'ronin' });
    expect(await inRepo(() => getCiHosting())).toMatchObject({ since: '2026-10-25T12:00:00.000Z', label: 'ronin', seen: ['7:1', '8:1'] });
    // The quota registry has the minutes out until the month ends (#508).
    expect(await quotaFor(actionsQuotaKey(REPO), new Date('2026-10-25T12:00:00Z'))).toMatchObject({
      state: 'exhausted',
      resetAt: '2026-11-01T00:00:00.000Z',
      hostedBy: 'ronin',
    });

    // Each attempt is looked at once.
    calls.length = 0;
    await inRepo(() => followCiQuota(new Date('2026-10-25T12:30:00Z')));
    expect(writes()).toEqual([]);
    expect(calls.filter((c) => c.path.includes('/jobs'))).toEqual([]);
  });

  // A run from before the workflow read CI_RUNNER, sent again from GitHub's
  // page, lands on GitHub's runners and fails the same way every time.
  it('sends a run again only once, even if its next attempt fails for the minutes too', async () => {
    await inRepo(() => followCiQuota(new Date('2026-10-25T12:00:00Z')));
    github = (call) => {
      if (call.path.startsWith(`/repos/${REPO}/actions/runs?`)) return { status: 200, body: { workflow_runs: [{ id: 7, run_attempt: 2, name: 'CI' }] } };
      if (call.path === `/repos/${REPO}/actions/runs/7/attempts/2/jobs`) return { status: 200, body: { jobs: [{ id: 71, conclusion: 'failure', steps: [] }] } };
      if (call.path === `/repos/${REPO}/check-runs/71/annotations`) return { status: 200, body: [{ message: OUT }] };
      return actions(call);
    };
    calls.length = 0;

    await inRepo(() => followCiQuota(new Date('2026-10-25T12:20:00Z')));

    expect(writes()).toEqual([]);
    expect(await inRepo(() => getCiHosting())).toMatchObject({ rerun: [7], seen: ['7:1', '8:1', '7:2'] });
  });

  it('gives the CI back to GitHub when the month changes', async () => {
    await inRepo(() => followCiQuota(new Date('2026-10-25T12:00:00Z')));
    calls.length = 0;
    github = (call) => (call.path.includes('/actions/runs?') ? { status: 200, body: { workflow_runs: [] } } : actions(call));
    await inRepo(() => followCiQuota(new Date('2026-11-01T00:10:00Z')));
    expect(writes()).toEqual([`DELETE /repos/${REPO}/actions/variables/CI_RUNNER`]);
    expect((await inRepo(() => getCiHosting())).since).toBeUndefined();
  });

  it('does nothing for a repo the runner is not registered for', async () => {
    await writeFile(join(turns, 'runners.json'), '[]');
    await inRepo(() => followCiQuota(new Date('2026-10-25T12:00:00Z')));
    expect(calls).toEqual([]);
  });
});
