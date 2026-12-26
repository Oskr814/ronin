import { beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeHost } from './fake-host.js';

// The repo's code host and its CI: the fake integration (#970).
let host: FakeHost;
vi.mock('@platform/integrations/registry/code-of.js', () => ({ codeOf: async () => host.repoCode() }));
const recordFoundReleases = vi.fn(async (..._args: unknown[]) => 0);
vi.mock('../deploy.js', () => ({ recordFoundReleases: (...args: unknown[]) => recordFoundReleases(...args) }));

// The announcement (deploys/novedades/announce.ts, #462), with its claim: what's
// checked here is that each deploy is announced once.
const announced: string[] = [];
const announceUpdate = vi.fn(async (r: DeployRecord) => {
  if (r.state === 'deployed' && !r.prerelease && (await claimNotice(r))) announced.push(r.tag);
});
vi.mock('@domains/deploys/novedades/announce.js', () => ({ announceUpdate: (r: DeployRecord) => announceUpdate(r) }));

import { withActiveRepo } from '@platform/agents/repo-context.js';
import type { CiRun } from '@platform/integrations/contract/code-ci.js';
import { recordRelease, releasesOfPrs } from '@domains/model/releases.js';
import { checkDeploy, deployState, followDeploys, NO_RUNS_AFTER_MS } from '../follow.js';
import { addDeploy, claimNotice, listDeploys } from '../store.js';
import type { DeployRecord } from '../types.js';
import { RERUN_WINDOW_MS } from '../watched.js';
import { useTestDb } from '@platform/db/use-test-db.js';

// The deploys, their releases in the model and the sessions are in the database (#831).
const db = useTestDb([
  'change_releases',
  'events',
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

const run = (state: CiRun['state'], sha = 'abc'): CiRun => ({
  id: 'run-1',
  name: 'Deploy',
  state,
  event: 'push',
  url: 'https://code.example.com/acme/app/actions/runs/1',
  headSha: sha,
});
let runsOf: ReturnType<typeof vi.spyOn>;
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

// How the model has PR #3's releases: the portal's requests read them there (#838).
const released = async (pr = 3) => (await releasesOfPrs(db(), 'acme/app', [pr])).map((r) => ({ tag: r.tag, state: r.state, ended: r.endedAt !== null }));
const publish = (tag = 'v1.0.1', prerelease = false) => recordRelease(db(), { repo: 'acme/app', tag, prerelease, prs: [3], at: AT });

beforeEach(async () => {
  vi.clearAllMocks();
  announced.length = 0;
  host = new FakeHost();
  runsOf = vi.spyOn(host.fake.ci!, 'runsOf');
});

describe('deployState', () => {
  it('waits while a run goes or none showed up yet, and gives up on runs after a while', () => {
    expect(deployState([], 60_000)).toBe('running');
    expect(deployState([], NO_RUNS_AFTER_MS + 1)).toBe('unknown');
    expect(deployState([run('success'), run('pending')], 0)).toBe('running');
    expect(deployState([run('success'), run('skipped')], 0)).toBe('deployed');
    expect(deployState([run('success'), run('failure')], 0)).toBe('failed');
  });
});

describe('followDeploys', () => {
  it('leaves in the model how a deployed release ended, and tells its people', async () => {
    await addDeploy(record());
    await publish();
    host.runs('v1.0.1', [run('success'), run('failure', 'otro-sha')]);

    await follow();

    expect(runsOf).toHaveBeenCalledWith({ repo: 'acme/app' }, 'v1.0.1');
    expect((await listDeploys())[0]).toMatchObject({ state: 'deployed', runs: [{ name: 'Deploy', conclusion: 'success' }] });
    expect(await released()).toEqual([{ tag: 'v1.0.1', state: 'deployed', ended: true }]);
    expect(announced).toEqual(['v1.0.1']);
  });

  it('notes a deployed pre-release without mailing anyone', async () => {
    await addDeploy(record({ prerelease: true }));
    await publish('v1.0.1', true);
    host.runs('v1.0.1', [run('success')]);

    await follow();

    expect(await released()).toEqual([{ tag: 'v1.0.1', state: 'deployed', ended: true }]);
    expect(announced).toEqual([]);
  });

  it('notes a failed one, and mails nobody', async () => {
    await addDeploy(record());
    await publish();
    host.runs('v1.0.1', [run('failure')]);

    await follow();

    expect((await listDeploys())[0].state).toBe('failed');
    expect(await released()).toEqual([{ tag: 'v1.0.1', state: 'failed', ended: true }]);
    expect(announced).toEqual([]);
  });

  it('leaves a running one, and drops one no run showed up for', async () => {
    await addDeploy(record());
    await addDeploy(record({ tag: 'v1.0.2', at: '2026-10-18T08:00:00Z' }));
    await publish();
    host.runs('v1.0.1', [run('pending')]);

    await follow();

    expect(Object.fromEntries((await listDeploys()).map((d) => [d.tag, d.state]))).toEqual({ 'v1.0.1': 'running', 'v1.0.2': 'unknown' });
    expect(await released()).toEqual([{ tag: 'v1.0.1', state: 'published', ended: false }]);
  });

  it('follows a failed one re-run on GitHub: going again, then deployed', async () => {
    await addDeploy(record({ state: 'failed', endedAt: AT, runs: [{ name: 'Deploy', conclusion: 'failure', url: '' }] }));
    await publish();
    host.runs('v1.0.1', [run('failure')]);
    await follow();
    expect((await listDeploys())[0].state).toBe('failed');

    host.runs('v1.0.1', [run('pending')]);
    await follow();
    const again = (await listDeploys())[0];
    expect(again.state).toBe('running');
    expect(again.endedAt).toBeUndefined();
    expect(await released()).toEqual([{ tag: 'v1.0.1', state: 'published', ended: false }]);

    host.runs('v1.0.1', [run('success')]);
    await follow();
    expect((await listDeploys())[0]).toMatchObject({ state: 'deployed', runs: [{ conclusion: 'success' }] });
    expect(await released()).toEqual([{ tag: 'v1.0.1', state: 'deployed', ended: true }]);
    expect(announced).toEqual(['v1.0.1']);
  });

  it('stops looking at a failed one once GitHub no longer re-runs it', async () => {
    await addDeploy(record({ state: 'failed', endedAt: AT }));

    await follow(Date.parse(AT) + RERUN_WINDOW_MS + 1);

    expect(runsOf).not.toHaveBeenCalled();
  });

  it('only follows the active repo', async () => {
    await addDeploy(record({ repo: 'otro/repo' }));

    await follow();

    expect(runsOf).not.toHaveBeenCalled();
  });
});

// A code host without its own CI (#970): no run ever shows up, and the
// deploy ends unknown, as one whose workflow doesn't run on the tag.
describe('a host without CI', () => {
  it('leaves a deploy running, then unknown', async () => {
    host = new FakeHost('acme/app', { ciJobs: false });
    await addDeploy(record());

    await follow();
    const running = (await listDeploys())[0].state;
    await follow(Date.parse(AT) + NO_RUNS_AFTER_MS + 1);

    expect(running).toBe('running');
    expect((await listDeploys())[0].state).toBe('unknown');
  });
});

describe('following a deploy to the end (#462)', () => {
  it('looks for releases made outside ronin before following', async () => {
    await follow();

    expect(recordFoundReleases).toHaveBeenCalled();
  });

  it('tells its people once, even when the board and the tick see it end at the same time', async () => {
    await addDeploy(record());
    host.runs('v1.0.1', [run('success')]);
    const [first] = await listDeploys();

    await inRepo(() => Promise.all([checkDeploy(first), checkDeploy(first), followDeploys(Date.parse(AT) + 10 * 60_000)]));

    expect(announced).toEqual(['v1.0.1']);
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
