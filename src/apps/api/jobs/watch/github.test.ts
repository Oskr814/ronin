import { describe, expect, it, vi } from 'vitest';
import type { LiveEvent } from '@platform/events/bus.js';
import { IntegrationError } from '@platform/integrations/contract/errors.js';
import type { ChangeProbe, CheckState } from '@platform/integrations/github/probe.js';
import { SLOW_MS, WORKING_EVERY_MS } from './cadence.js';
import { GithubWatch, LIST_IDLE_MS, LIST_WAITING_MS, type GithubWatchDeps } from './github.js';

vi.mock('@platform/logger.js', () => ({ log: { error: vi.fn(), info: vi.fn() } }));

const T0 = Date.parse('2026-12-22T12:00:00Z');
const REPO = 'contoso/contoso';

// contoso has a work waiting and one open pull request, #7.
function world(over: Partial<GithubWatchDeps> = {}) {
  const asked: string[] = [];
  const told: LiveEvent[] = [];
  const ticked: string[] = [];
  const state = { viewing: new Set<string>(), headSha: 'a1', listChanged: false, probe: {} as Partial<ChangeProbe>, runs: null as ChangeProbe['seen']['runs'] };
  const deps: GithubWatchDeps = {
    repos: async () => [REPO, 'northwind/shoppingcart'],
    changes: async () => [{ repo: REPO, number: 7, headSha: state.headSha }],
    viewing: async () => state.viewing,
    waiting: async (repo) => repo === REPO,
    kind: async () => 'issues',
    list: async (repo) => {
      asked.push(repo);
      return { changed: state.listChanged, numbers: state.listChanged ? [3] : [], seen: { etag: 'W/"1"', at: null } };
    },
    change: async (repo, number) => {
      asked.push(`${repo}#${number}`);
      const seen = { pull: { etag: 'W/"2"', print: '' }, sha: state.headSha, runs: state.runs, statuses: null };
      return { changed: false, decides: false, open: true, checks: 'success' as CheckState, seen, ...state.probe };
    },
    typical: async () => new Map(),
    learn: vi.fn(async () => undefined),
    tell: (event) => void told.push(event),
    tick: async (repo) => void ticked.push(repo),
    ...over,
  };

  return { watch: new GithubWatch(deps), deps, state, asked, told, ticked, clear: () => asked.splice(0) };
}

describe('what changes on GitHub outside ronin (#1293)', () => {
  it('asks for each list by what waits in it', async () => {
    const { watch, asked, clear } = world({ changes: async () => [] });
    await watch.pass(T0);
    clear();

    await watch.pass(T0 + LIST_WAITING_MS);
    await watch.pass(T0 + LIST_IDLE_MS);

    expect(asked).toEqual([REPO, REPO, 'northwind/shoppingcart']);
  });

  it('asks at once for what someone just opened', async () => {
    const { watch, state, asked, clear } = world();
    await watch.pass(T0);
    clear();
    state.viewing = new Set([REPO, `${REPO}#7`]);

    await watch.pass(T0 + 1_000);
    await watch.pass(T0 + 2_000);

    expect(asked.sort()).toEqual([REPO, `${REPO}#7`]);
  });

  it('tells the dashboard what moved, and queues a tick only for what the planner waits for', async () => {
    const { watch, state, told, ticked } = world();
    await watch.pass(T0);
    state.probe = { changed: true, decides: false };
    await watch.pass(T0 + 60_000);
    const forOneCheck = [...ticked];
    state.probe = { changed: true, decides: true };

    await watch.pass(T0 + 120_000);

    expect(told).toEqual([
      { type: 'github', repo: REPO, numbers: [7] },
      { type: 'github', repo: REPO, numbers: [7] },
    ]);
    expect([forOneCheck, ticked]).toEqual([[], [REPO]]);
  });

  it('asks right after ronin pushes', async () => {
    const { watch, state, asked, clear } = world();
    await watch.pass(T0);
    clear();
    state.headSha = 'b2';

    await watch.pass(T0 + 5_000);

    expect(asked).toEqual([`${REPO}#7`]);
  });

  it('stops asking for one that merged or closed', async () => {
    const { watch, state, asked, clear } = world();
    state.probe = { open: false };
    await watch.pass(T0);
    clear();

    await watch.pass(T0 + 60 * 60_000);

    expect(asked).toEqual([REPO, 'northwind/shoppingcart']);
  });

  it("learns how long the repository's checks take when it sees them end", async () => {
    const { watch, state, deps } = world();
    const runs = { etag: null, print: '', startedAt: T0, endedAt: null };
    state.runs = { ...runs, state: 'pending' };
    await watch.pass(T0);
    state.runs = { ...runs, state: 'success', endedAt: T0 + 480_000 };

    await watch.pass(T0 + 500_000);
    await watch.pass(T0 + 900_000);

    expect(vi.mocked(deps.learn).mock.calls).toEqual([[REPO, 480_000]]);
  });

  it("follows someone else's checks only while they run and someone looks, without a tick", async () => {
    // Arrange
    const others = [
      { repo: REPO, number: 20, headSha: 'c3', checking: true },
      { repo: REPO, number: 21, headSha: 'd4', checking: false },
    ];
    const { watch, state, asked, told, ticked, clear } = world({ changes: async () => [], shown: async () => others });
    await watch.pass(T0);
    const alone = asked.filter((what) => what.includes('#'));
    clear();
    state.viewing = new Set([REPO]);

    // Act
    await watch.pass(T0 + 5_000);

    // Assert
    expect(alone).toEqual([]);
    expect(asked.filter((what) => what.includes('#'))).toEqual([`${REPO}#20`]);
    // They had ended before the first look: the list still shows them running.
    expect(told).toEqual([{ type: 'github', repo: REPO, numbers: [20] }]);
    expect(ticked).toEqual([]);
  });

  it('with webhooks, says nothing of a change a delivery already brought (#617)', async () => {
    const delivered = { at: null as Date | null };
    const { watch, state, told, ticked } = world({ delivered: async () => delivered.at });
    await watch.pass(T0);
    state.probe = { changed: true, decides: true };
    delivered.at = new Date(T0 + 30_000);
    await watch.pass(T0 + 60_000);
    const withDelivery = [told.length, ticked.length];

    await watch.pass(T0 + 120_000);

    expect(withDelivery).toEqual([0, 0]);
    expect([told.length, ticked.length]).toEqual([1, 1]);
  });

  it('waits for GitHub to give calls back when it runs out, and goes on with the rest', async () => {
    const failing = new IntegrationError('rate_limited', 'sin cuota', { resetAt: new Date(T0 + 20 * 60_000) });
    let tries = 0;
    const { watch, asked } = world({
      change: async () => {
        tries++;
        throw failing;
      },
    });
    await watch.pass(T0);

    await watch.pass(T0 + 19 * 60_000);
    await watch.pass(T0 + 21 * 60_000);

    expect(tries).toBe(2);
    expect(asked).toContain(REPO);
  });

  it("asks every half hour for someone else's pull request that was being worked with, and keeps the pace of the model's", async () => {
    // Arrange
    const other = 'northwind/shoppingcart#8';
    const shown = async () => [8, 9].map((number) => ({ repo: 'northwind/shoppingcart', number, headSha: 'b1', checking: false }));
    const { watch, asked, clear } = world({ shown, working: async () => new Set([other, `${REPO}#7`]) });
    await watch.pass(T0);
    const first = clear().filter((key) => key.includes('#'));

    // Act
    await watch.pass(T0 + SLOW_MS);
    const early = clear().filter((key) => key.includes('#'));
    await watch.pass(T0 + WORKING_EVERY_MS);

    // Assert
    expect(first.sort()).toEqual([`${REPO}#7`, other]);
    expect(early).toEqual([`${REPO}#7`]);
    expect(asked).toContain(other);
  });
});
