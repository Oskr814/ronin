import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GithubClient } from './client.js';
import { NO_PROBE, probeRepo, type ProbeState } from './probe.js';
import { startGithubSimulator, type RunningSimulator } from './simulator/server.js';

// Whether something changed in a repo, without webhooks (#503), against the
// simulated GitHub over HTTP.
describe('the probe of a repo', () => {
  const REPO = 'contoso/contoso';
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

  // A ronin PR whose checks are running.
  const roninPr = () => {
    gh.sim.push(REPO, 'ronin/1/slice-1');
    const pr = gh.sim.createPull(REPO, gh.sim.user('ana'), { title: 'El total', head: 'ronin/1/slice-1', base: 'main' });
    gh.sim.setCheck(REPO, 'ronin/1/slice-1', { name: 'test', status: 'in_progress' });
    return pr;
  };

  const probe = (last: ProbeState, prs = false, linked: number[] = []) => probeRepo(client, REPO, last, { prs, linked });

  it('only takes the picture the first time', async () => {
    const first = await probe(NO_PROBE, true);

    expect(first.changed).toBe(false);
    expect(first.next.etag).toMatch(/^W\//);
    expect(first.next.prs).toBe('');
  });

  it('spends nothing when nothing changed: GitHub answers 304', async () => {
    const { next } = await probe(NO_PROBE);
    const spent = gh.sim.requests.length;

    const again = await probe(next);

    expect(again).toEqual({ changed: false, numbers: [], next });
    expect(gh.sim.requests.length).toBe(spent + 1);
    expect(readings.at(-1)).toEqual(readings.at(-2));
  });

  it('sees an issue that changed: a label, a comment, a close', async () => {
    const { next } = await probe(NO_PROBE);
    gh.sim.advance(1000);
    gh.sim.setLabels(gh.sim.item(REPO, 1), ['ronin:blocked']);

    const after = await probe(next);

    expect(after.changed).toBe(true);
    expect(after.numbers).toEqual([1]);
  });

  it("sees a check of a ronin PR that ended, which doesn't touch the PR", async () => {
    const pr = roninPr();
    const { next } = await probe(NO_PROBE, true);
    gh.sim.setCheck(REPO, 'ronin/1/slice-1', { name: 'test', conclusion: 'failure' });

    const after = await probe(next, true);

    expect(after.changed).toBe(true);
    expect(after.numbers).toEqual([pr.number]);
    expect(after.next.etag).toBe(next.etag);
  });

  it('leaves out the PRs that are not ronin, and the PRs when nothing waits for them', async () => {
    gh.sim.push(REPO, 'feature/export');
    gh.sim.createPull(REPO, gh.sim.user('ana'), { title: 'Exportar', head: 'feature/export', base: 'main' });
    roninPr();
    const { next } = await probe(NO_PROBE, true);
    gh.sim.setCheck(REPO, 'feature/export', { name: 'test', conclusion: 'failure' });
    gh.sim.setCheck(REPO, 'ronin/1/slice-1', { name: 'test', conclusion: 'success' });

    const theirs = await probe(next, false);

    expect(theirs.changed).toBe(false);
    expect(gh.sim.requests.filter((r) => r.operation === 'PullRequestsByUpdated')).toHaveLength(1);
  });

  it('follows a PR linked by hand to an issue as one of ronin, though its branch is not (#955)', async () => {
    gh.sim.push(REPO, 'feature/export');
    const pr = gh.sim.createPull(REPO, gh.sim.user('ana'), { title: 'Exportar', head: 'feature/export', base: 'main' });
    const { next } = await probe(NO_PROBE, true, [pr.number]);
    gh.sim.setCheck(REPO, 'feature/export', { name: 'test', conclusion: 'failure' });

    const after = await probe(next, true, [pr.number]);

    expect(after.changed).toBe(true);
    expect(after.numbers).toEqual([pr.number]);
  });
});
