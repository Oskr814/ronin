import { describe, expect, it, vi } from 'vitest';
import type { CheckState } from '@platform/integrations/github/probe.js';
import type { FollowedDeploy } from '@domains/deploys/watched.js';
import { CHECKS_MS, SLOW_MS, VIEWED_MS } from './cadence.js';
import { DeployWatch, type DeployWatchDeps } from './deploys.js';
import { LIST_IDLE_MS } from './github.js';

vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));

const T0 = Date.parse('2026-12-22T12:00:00Z');
const REPO = 'contoso/contoso';
const going: FollowedDeploy = { repo: REPO, tag: 'v1.0.0', sha: 'a1', state: 'running' };

// contoso deploys; its workflows say `runs`, and GitHub has a release ronin doesn't know when `found`.
function world(over: Partial<DeployWatchDeps> = {}) {
  const asked: string[] = [];
  const queued: string[] = [];
  const state = { followed: [] as FollowedDeploy[], viewing: new Set<string>(), runs: 'pending' as CheckState, found: false };
  const watch = new DeployWatch({
    repos: async () => [REPO],
    followed: async () => state.followed,
    viewing: async () => state.viewing,
    releases: async (repo, last) => {
      asked.push(repo);
      return { changed: state.found, releases: [], seen: last };
    },
    unrecorded: async () => state.found,
    runs: async ({ tag }, last) => {
      asked.push(tag);
      return { changed: state.runs !== last.state, state: state.runs, seen: { etag: null, state: state.runs } };
    },
    follow: async (repo) => void queued.push(repo),
    ...over,
  });

  return { watch, state, asked, queued, clear: () => asked.splice(0) };
}

describe('the releases and the deploys, without webhooks (#1476)', () => {
  it('asks for nothing where no repository deploys', async () => {
    const { watch, state, asked } = world({ repos: async () => [] });
    state.followed = [going];

    await watch.pass(T0);

    expect(asked).toEqual([]);
  });

  it('asks for the releases every 5 minutes, and sooner with the dashboard open', async () => {
    const { watch, state, asked, clear } = world();
    await watch.pass(T0);
    clear();

    await watch.pass(T0 + SLOW_MS - 1);
    const early = clear();
    await watch.pass(T0 + SLOW_MS);
    state.viewing = new Set([REPO]);
    await watch.pass(T0 + SLOW_MS + 1);
    await watch.pass(T0 + SLOW_MS + 1 + VIEWED_MS);

    expect(early).toEqual([]);
    expect(asked).toEqual([REPO, REPO, REPO]);
  });

  it('follows a release made outside ronin, and nothing when it has them all', async () => {
    const { watch, state, queued } = world();
    await watch.pass(T0);
    const before = [...queued];
    state.found = true;

    await watch.pass(T0 + SLOW_MS);

    expect([before, queued]).toEqual([[], [REPO]]);
  });

  it('follows a deploy once when its workflows end, asking at least every minute', async () => {
    const { watch, state, asked, queued } = world();
    state.followed = [going];
    for (let at = 0; at <= 10 * 60_000; at += 5_000) await watch.pass(T0 + at);
    const [looks, before] = [asked.filter((what) => what === going.tag).length, [...queued]];
    state.runs = 'success';

    await watch.pass(T0 + 10 * 60_000 + CHECKS_MS);
    await watch.pass(T0 + 10 * 60_000 + 2 * CHECKS_MS);

    expect(looks).toBeGreaterThanOrEqual(10);
    expect(looks).toBeLessThan(15);
    expect([before, queued]).toEqual([[], [REPO]]);
  });

  it('follows at once one that had ended before the first look, and not one with no workflow yet', async () => {
    const ended = world();
    ended.state.followed = [going];
    ended.state.runs = 'failure';
    const none = world();
    none.state.followed = [going];
    none.state.runs = 'none';

    await Promise.all([ended.watch.pass(T0), none.watch.pass(T0)]);

    expect([ended.queued, none.queued]).toEqual([[REPO], []]);
  });

  it('asks seldom for a failed one, and sees it run again', async () => {
    const { watch, state, asked, queued } = world();
    state.followed = [{ ...going, state: 'failed' }];
    state.runs = 'failure';
    await watch.pass(T0);
    await watch.pass(T0 + LIST_IDLE_MS - 1);
    const [looks, before] = [asked.filter((what) => what === going.tag).length, [...queued]];
    state.runs = 'pending';

    await watch.pass(T0 + LIST_IDLE_MS);

    expect([looks, before, queued]).toEqual([1, [], [REPO]]);
  });

  it('goes on with the deploys when the releases cannot be read, and asks again in a minute', async () => {
    const releases = vi.fn(async () => Promise.reject(new Error('se cortó')));
    const { watch, state, queued } = world({ releases });
    state.followed = [going];
    state.runs = 'success';

    await watch.pass(T0);
    await watch.pass(T0 + 59_000);
    await watch.pass(T0 + 60_000);

    expect(queued).toEqual([REPO]);
    expect(releases).toHaveBeenCalledTimes(2);
  });
});
