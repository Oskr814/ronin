import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GithubClient } from './client.js';
import { NO_LIST, NO_RELEASES, NO_RUNS, NOTHING_SEEN, probeChange, probeList, probeReleases, probeRuns, type ChangeSeen, type ListSeen } from './probe.js';
import { startGithubSimulator, type RunningSimulator } from './simulator/server.js';

// Whether something changed in a repository, without webhooks (#503, #1293),
// against the simulated GitHub over HTTP.
describe('the probes of a repository', () => {
  const REPO = 'contoso/contoso';
  const BRANCH = 'ronin/1/slice-1';
  let gh: RunningSimulator;
  let client: GithubClient;
  let readings: number[];

  beforeEach(async () => {
    gh = await startGithubSimulator();
    const { token } = gh.sim.addUser('ana');
    gh.sim.addRepo(REPO);
    gh.sim.createIssue(REPO, { title: 'El total', by: 'ana' });
    readings = [];
    client = new GithubClient({ token, baseUrl: gh.url, onRateLimit: (r) => void readings.push(r.remaining ?? -1) });
  });

  afterEach(async () => gh.stop());

  // A pull request of ronin's whose checks are running.
  const openPull = () => {
    gh.sim.push(REPO, BRANCH);
    const pr = gh.sim.createPull(REPO, gh.sim.user('ana'), { title: 'El total', head: BRANCH, base: 'main' });
    gh.sim.setCheck(REPO, BRANCH, { name: 'test', status: 'in_progress' });
    return pr.number;
  };

  describe('its list', () => {
    const list = (last: ListSeen = NO_LIST, kind: 'issues' | 'pulls' = 'issues') => probeList(client, REPO, last, kind);

    it('only takes the picture the first time', async () => {
      const first = await list();

      expect(first).toEqual({ changed: false, numbers: [], seen: { etag: expect.stringMatching(/^W\//), at: expect.any(String) } });
    });

    it('spends nothing when nothing changed: GitHub answers 304', async () => {
      const { seen } = await list();

      const again = await list(seen);

      expect(again).toEqual({ changed: false, numbers: [], seen });
      expect(readings.at(-1)).toEqual(readings.at(-2));
    });

    it('sees an issue that changed, and not when only its pull requests are asked for', async () => {
      const [issues, pulls] = [await list(), await list(NO_LIST, 'pulls')];
      gh.sim.advance(1000);
      gh.sim.setLabels(gh.sim.item(REPO, 1), ['ronin:blocked']);

      const [byIssues, byPulls] = [await list(issues.seen), await list(pulls.seen, 'pulls')];

      expect(byIssues).toMatchObject({ changed: true, numbers: [1] });
      expect(byPulls.changed).toBe(false);
    });
  });

  it('says every one that changed since the last time, not only the last', async () => {
    // Arrange
    gh.sim.createIssue(REPO, { title: 'Cupones', by: 'ana' });
    gh.sim.createIssue(REPO, { title: 'Envíos', by: 'ana' });
    gh.sim.advance(1000);
    gh.sim.setLabels(gh.sim.item(REPO, 3), ['a']);
    const { seen } = await probeList(client, REPO, NO_LIST, 'issues');
    gh.sim.advance(1000);
    gh.sim.setLabels(gh.sim.item(REPO, 1), ['b']);
    gh.sim.setLabels(gh.sim.item(REPO, 2), ['b']);

    // Act
    const after = await probeList(client, REPO, seen, 'issues');

    // Assert
    expect(after.numbers).toEqual(expect.arrayContaining([1, 2]));
  });

  describe('a pull request', () => {
    const look = (number: number, last: ChangeSeen = NOTHING_SEEN, checks = false) => probeChange(client, REPO, number, last, { checks });

    it('only takes the picture the first time, with its checks', async () => {
      const first = await look(openPull());

      expect(first).toMatchObject({ changed: false, decides: false, open: true, checks: 'pending' });
    });

    it('spends nothing while nothing moves', async () => {
      const number = openPull();
      // The first read makes GitHub compute whether it merges.
      const { seen } = await look(number, (await look(number)).seen);
      const spent = readings.at(-1);

      const again = await look(number, seen);

      expect(again).toMatchObject({ changed: false, decides: false });
      expect(readings.at(-1)).toBe(spent);
    });

    it("sees its checks end, which doesn't touch the pull request", async () => {
      const number = openPull();
      const { seen } = await look(number);
      gh.sim.setCheck(REPO, BRANCH, { name: 'test', conclusion: 'failure' });

      const after = await look(number, seen);

      expect(after).toMatchObject({ changed: true, decides: true, checks: 'failure' });
    });

    it('tells one check that ended from all of them: the planner waits for all', async () => {
      const number = openPull();
      gh.sim.setCheck(REPO, BRANCH, { name: 'lint', status: 'in_progress' });
      const { seen } = await look(number);
      gh.sim.setCheck(REPO, BRANCH, { name: 'lint', conclusion: 'success' });

      const after = await look(number, seen);

      expect(after).toMatchObject({ changed: true, decides: false, checks: 'pending' });
    });

    it('stops asking for checks that ended, unless told to', async () => {
      const number = openPull();
      gh.sim.setCheck(REPO, BRANCH, { name: 'test', conclusion: 'success' });
      const { seen } = await look(number, (await look(number)).seen);
      const asked = () => gh.sim.requests.length;
      const before = asked();

      const { seen: same } = await look(number, seen);
      const alone = asked() - before;
      await look(number, same, true);

      expect(alone).toBe(1);
      expect(asked() - before - alone).toBe(3);
    });

    it('sees a push, and asks for the checks of the new commit', async () => {
      const number = openPull();
      gh.sim.setCheck(REPO, BRANCH, { name: 'test', conclusion: 'success' });
      const { seen } = await look(number);
      gh.sim.advance(1000);
      gh.sim.push(REPO, BRANCH);

      const after = await look(number, seen);

      expect(after).toMatchObject({ changed: true, decides: true, checks: 'none' });
      expect(after.seen.sha).not.toBe(seen.sha);
    });
  });

  describe('its releases and their workflows (#1476)', () => {
    const publish = (tag: string) => client.rest('POST', `/repos/${REPO}/releases`, { tag_name: tag });

    it('says which ones there are the first time, and spends nothing while there is no other', async () => {
      await publish('v1.0.0');
      const first = await probeReleases(client, REPO, NO_RELEASES);
      const spent = readings.at(-1);

      const again = await probeReleases(client, REPO, first.seen);

      expect(first).toMatchObject({ changed: true, releases: [{ tag: 'v1.0.0', publishedAt: expect.any(Date) }] });
      expect(again).toEqual({ changed: false, releases: [], seen: first.seen });
      expect(readings.at(-1)).toBe(spent);
    });

    it('sees a new one', async () => {
      await publish('v1.0.0');
      const { seen } = await probeReleases(client, REPO, NO_RELEASES);
      await publish('v1.1.0');

      const after = await probeReleases(client, REPO, seen);

      expect(after.changed).toBe(true);
      expect(after.releases.map((r) => r.tag)).toEqual(['v1.1.0', 'v1.0.0']);
    });

    it("follows only the runs of the tag, on the release's commit, until all end", async () => {
      // Arrange
      const release = { tag: 'v1.0.0', sha: 'a'.repeat(40) };
      const add = (name: string, headSha: string, refName: string) => gh.sim.addRun(REPO, { name, state: 'success', event: 'release', headSha, refName });
      const none = await probeRuns(client, REPO, release, NO_RUNS);
      add('Deploy', 'b'.repeat(40), 'v1.0.0');
      add('Deploy', release.sha, 'main');
      const others = await probeRuns(client, REPO, release, none.seen);
      const run = add('Deploy', release.sha, 'v1.0.0');
      Object.assign(run, { status: 'in_progress', conclusion: null });
      const going = await probeRuns(client, REPO, release, others.seen);
      Object.assign(run, { status: 'completed', conclusion: 'skipped' });

      // Act
      const ended = await probeRuns(client, REPO, release, going.seen);
      const again = await probeRuns(client, REPO, release, ended.seen);

      // Assert
      expect([none, others, going, ended, again].map((p) => [p.changed, p.state])).toEqual([
        [true, 'none'],
        [false, 'none'],
        [true, 'pending'],
        [true, 'success'],
        [false, 'success'],
      ]);
    });
  });
});
