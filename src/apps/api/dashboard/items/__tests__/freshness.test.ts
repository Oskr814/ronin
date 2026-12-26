import { describe, it, expect, vi } from 'vitest';

const expired: string[] = [];
// What was read again, and " (waits)" when the next request waits for it.
const waits = (opts?: { wait?: boolean }) => (opts?.wait ? ' (waits)' : '');
vi.mock('../github.js', () => ({
  expireGithub: (repo: string, opts?: { wait?: boolean }) => expired.push(`repo ${repo}${waits(opts)}`),
  mergedOnGithub: (repo: string, numbers: number[]) => expired.push(`merged ${repo}#${numbers.join(',')}`),
  forgetGithub: (repo: string) => expired.push(`forgot ${repo}`),
  distrustGithub: () => expired.push('every repo'),
}));
vi.mock('../service/snapshot.js', () => ({ forgetReadiness: () => expired.push('readiness') }));
vi.mock('../detail.js', () => ({
  expireDetails: (repo: string, n: number, opts?: { wait?: boolean }) => expired.push(`page ${repo}#${n}${waits(opts)}`),
  expireWorkDetails: (id: string) => expired.push(`page ${id}`),
  distrustDetails: () => expired.push('every page'),
}));
vi.mock('../tracker.js', () => ({ forgetOpen: () => expired.push('queues') }));
vi.mock('../files.js', () => ({
  expireFiles: (repo: string, n: number, opts?: { wait?: boolean }) => expired.push(`files ${repo}#${n}${waits(opts)}`),
  expireReviewsOf: (repo: string, n: number) => expired.push(`mine ${repo}#${n}`),
}));
vi.mock('@domains/explorations/review.js', () => ({
  expireExploration: (repo: string, n: number, opts?: { wait?: boolean }) => expired.push(`exploration ${repo}#${n}${waits(opts)}`),
}));

const { applyGithubChange, applyLiveEvent, githubChangeOf } = await import('../freshness.js');
const { notifyChange } = await import('@platform/events/changes.js');

const TRACKED = ['acme/tienda'];
const repository = { full_name: 'acme/tienda' };

// #368: a webhook reads again what the dashboard has open of what it's about.
describe('what a webhook changes on the dashboard', () => {
  it('a comment: only the page of its issue or PR', () => {
    expect(githubChangeOf('issue_comment', { repository, issue: { number: 7 } }, TRACKED)).toEqual({
      repo: 'acme/tienda',
      numbers: [7],
      sidebar: false,
      page: true,
      files: false,
      reviews: false,
    });
  });

  it("a review: the sidebar, the page, the files and everyone's own", () => {
    expired.length = 0;
    applyGithubChange(githubChangeOf('pull_request_review', { repository, pull_request: { number: 12 } }, TRACKED)!);
    expect(expired).toEqual(['repo acme/tienda', 'page acme/tienda#12', 'files acme/tienda#12', 'exploration acme/tienda#12', 'mine acme/tienda#12']);
  });

  it('one merged: out of the open ones at once, before it is read again (#1171)', () => {
    expired.length = 0;

    applyGithubChange(githubChangeOf('pull_request', { repository, pull_request: { number: 12, merged: true } }, TRACKED)!);
    applyLiveEvent({ type: 'github', repo: 'acme/tienda', numbers: [13], merged: true });

    expect(expired.filter((e) => /^(merged|repo)/.test(e))).toEqual(['merged acme/tienda#12', 'repo acme/tienda', 'merged acme/tienda#13', 'repo acme/tienda']);
  });

  it('a check suite: the sidebar and its page, for each of its PRs', () => {
    expect(
      githubChangeOf('check_suite', { repository, check_suite: { pull_requests: [{ number: 12 }, { number: 13 }, { number: 12 }] } }, TRACKED),
    ).toMatchObject({ numbers: [12, 13], sidebar: true, page: true, files: false });
  });

  it('nothing for another repo, or an event the dashboard does not show', () => {
    expect(githubChangeOf('issues', { repository: { full_name: 'otra/cosa' }, issue: { number: 1 } }, TRACKED)).toBeNull();
    expect(githubChangeOf('release', { repository }, TRACKED)).toBeNull();
    expect(githubChangeOf('workflow_run', { repository }, TRACKED)).toBeNull();
  });
});

// #641: what another process says changed, on the bus, read again before the page asks.
describe('what the event bus changes on the dashboard', () => {
  it('a command that ended: its item, which the next request waits for, and the repo', () => {
    expired.length = 0;

    applyLiveEvent({ type: 'command', repo: 'acme/tienda', number: 12, status: 'done' });

    expect(expired).toEqual(['repo acme/tienda', 'page acme/tienda#12 (waits)', 'files acme/tienda#12 (waits)', 'exploration acme/tienda#12 (waits)']);
  });

  it("the companion's changes: the PR's files, read again and waited for, and its commits (#1028)", () => {
    expired.length = 0;

    applyLiveEvent({ type: 'pr-changes', repo: 'acme/tienda', number: 12 });

    expect(expired).toEqual(['files acme/tienda#12 (waits)']);
  });

  it('a command that failed, too: it may have left something', () => {
    expired.length = 0;

    applyLiveEvent({ type: 'command', repo: 'acme/tienda', number: 12, status: 'failed' });

    expect(expired).toContain('page acme/tienda#12 (waits)');
  });

  it('nothing for a command still queued or running', () => {
    expired.length = 0;

    applyLiveEvent({ type: 'command', repo: 'acme/tienda', number: 12, status: 'queued' });
    applyLiveEvent({ type: 'command', repo: 'acme/tienda', number: 12, status: 'running' });

    expect(expired).toEqual([]);
  });

  it('what the probe saw change: the repo and each number it could tell', () => {
    expired.length = 0;

    applyLiveEvent({ type: 'github', repo: 'acme/tienda', numbers: [7, 12] });

    expect(expired).toEqual([
      'repo acme/tienda',
      'page acme/tienda#7 (waits)',
      'files acme/tienda#7 (waits)',
      'page acme/tienda#12 (waits)',
      'files acme/tienda#12 (waits)',
      'exploration acme/tienda#7 (waits)',
      'exploration acme/tienda#12 (waits)',
    ]);
  });

  it('nothing for another event, or one without a repo', () => {
    expired.length = 0;

    applyLiveEvent({ type: 'ficha', repo: 'acme/tienda', number: 12 });
    applyLiveEvent({ type: 'chat' });

    expect(expired).toEqual([]);
  });
});

// #832: another domain says what it changed, and the tablero clears its own cache.
describe('what another domain changes on the dashboard', () => {
  it('the workspaces: what the installation is ready for', () => {
    expired.length = 0;

    notifyChange({ type: 'workspaces' });

    expect(expired).toEqual(['readiness']);
  });

  it('a repo: its sidebar, read again or from scratch', () => {
    expired.length = 0;

    notifyChange({ type: 'github', repo: 'acme/tienda' });
    notifyChange({ type: 'github', repo: 'acme/tienda', wait: true });
    notifyChange({ type: 'github', repo: 'acme/tienda', forget: true });

    expect(expired).toEqual(['repo acme/tienda', 'repo acme/tienda (waits)', 'forgot acme/tienda']);
  });
});

// #1293: what the periodic queries saw, and what nobody could say.
describe('what the trackers and a cut change on the dashboard', () => {
  it("another tracker's issues: their pages, and the ones nobody delegated", () => {
    expired.length = 0;

    applyLiveEvent({ type: 'tracker', repo: 'acme/tienda', items: ['tienda/ENG-12'] });

    expect(expired).toEqual(['page tienda/ENG-12', 'queues']);
  });

  it('everything, once the events are back after a cut', () => {
    expired.length = 0;

    applyLiveEvent({ type: 'reconnected' });

    expect(expired).toEqual(['every repo', 'every page']);
  });
});
