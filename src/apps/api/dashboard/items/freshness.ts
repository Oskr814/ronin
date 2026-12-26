import { expireExploration } from '@domains/explorations/review.js';
import { distrustDetails, expireDetails, expireWorkDetails } from './detail.js';
import { expireFiles, expireReviewsOf } from './files.js';
import { expireCommits } from './commits.js';
import { distrustGithub, expireGithub, forgetGithub, mergedOnGithub } from './github.js';
import { forgetOpen } from './tracker.js';
import { forgetReadiness } from './service/snapshot.js';
import type { LiveEvent } from '@platform/events/bus.js';
import { onChange } from '@platform/events/changes.js';

// What GitHub tells the webhook server (#368), on the dashboard's caches:
// the server and the dashboard are one process, so a webhook about an issue
// or a PR reads again whatever someone has open of it — its page, its
// files, its findings, and the repo for the sidebar — instead of waiting for
// the TTL. Nobody waits for those reads: what's there is served meanwhile.
// Something nobody has open is only marked stale, for its next request.

export interface GithubChange {
  repo: string;
  numbers: number[];
  // What of it changed: the sidebar's (state, labels, checks, reviews), an
  // item's page (its conversation), its PR's files and threads, everyone's
  // own (a review submitted).
  sidebar: boolean;
  page: boolean;
  files: boolean;
  reviews: boolean;
  // Its pull requests were merged.
  merged?: boolean;
}

interface Payload {
  repository?: { full_name?: string };
  issue?: { number?: number };
  pull_request?: { number?: number; merged?: boolean };
  check_suite?: { pull_requests?: Array<{ number?: number }> };
}

// What each event changes of what the dashboard shows.
const CHANGES: Record<string, Omit<GithubChange, 'repo' | 'numbers'>> = {
  issues: { sidebar: true, page: true, files: false, reviews: false },
  pull_request: { sidebar: true, page: true, files: true, reviews: false },
  issue_comment: { sidebar: false, page: true, files: false, reviews: false },
  pull_request_review: { sidebar: true, page: true, files: true, reviews: true },
  pull_request_review_comment: { sidebar: false, page: true, files: true, reviews: false },
  // Its page's read brings its checks (noteChange), of the ones someone works with.
  check_suite: { sidebar: true, page: true, files: false, reviews: false },
};

export function githubChangeOf(eventName: string, payload: Payload, trackedRepos: string[]): GithubChange | null {
  const repo = payload.repository?.full_name;
  const changes = CHANGES[eventName];
  if (!repo || !changes || !trackedRepos.includes(repo)) return null;
  const numbers = [payload.issue?.number, payload.pull_request?.number, ...(payload.check_suite?.pull_requests ?? []).map((pr) => pr.number)].filter(
    (n): n is number => typeof n === 'number',
  );
  const merged = eventName === 'pull_request' && payload.pull_request?.merged === true;

  return { repo, numbers: [...new Set(numbers)], ...changes, ...(merged ? { merged } : {}) };
}

export function applyGithubChange(change: GithubChange): void {
  if (change.merged) mergedOnGithub(change.repo, change.numbers);
  if (change.sidebar) expireGithub(change.repo);
  for (const n of change.numbers) {
    if (change.page) expireDetails(change.repo, n);
    if (change.files) {
      expireFiles(change.repo, n);
      expireCommits(change.repo, n);
      expireExploration(change.repo, n);
    }
    if (change.reviews) expireReviewsOf(change.repo, n);
  }
}

// After a write (#368), what it changed is read again right away instead of
// dropped: the item's page and its PR's files, which the person's next
// request waits for (they expect to see what they did). The repo, for the
// sidebar, is only read again: it keeps serving the last read meanwhile (it
// never waits for a whole read of the repo).
export function expireItem(repo: string, numbers: number[], { files = true } = {}): void {
  for (const n of numbers) {
    expireDetails(repo, n, { wait: true });
    if (files) {
      expireFiles(repo, n, { wait: true });
      expireCommits(repo, n);
    }
  }
}

// What the event bus says changed (#641), on the same caches, so the page
// that hears of it reads what it left and not the read from before:
//
// - `command` that ended (done or failed): what the run left on its issue
//   or PR (a push that solved the conflicts, a comment). In both modes:
//   the runner is another process in a team's.
// - `github`: what the periodic queries saw change in a repo (jobs/watch/,
//   #1293): as a webhook, with the numbers they could tell.
//   `merged`: ronin just merged them.
// - `tracker`: the issues that changed in Linear or JIRA, by their id here.
// - `pr-changes`: the companion's changes, a push when they're sent.
//
// The page reads again on the same event (shell/state.ts, listenLive); the
// request waits for the read this starts.
export function applyLiveEvent(event: LiveEvent): void {
  // The events were cut for a while: what changed meanwhile nobody said.
  if (event.type === 'reconnected') {
    distrustGithub();
    distrustDetails();
    return;
  }
  const repo = event.repo;
  if (!repo) return;
  // The changes asked of a PR's companion moved (#1028): one sent pushed,
  // and the PR's commits and files are read again. The page asks for them
  // on this same event, and waits for that read: not the one from before.
  if (event.type === 'pr-changes' && typeof event.number === 'number') {
    expireFiles(repo, event.number, { wait: true });
    expireCommits(repo, event.number);
    return;
  }
  // What changed in Linear or JIRA (#1293): the pages of those issues, and
  // the ones nobody delegated yet.
  if (event.type === 'tracker') {
    for (const item of Array.isArray(event.items) ? event.items : []) if (typeof item === 'string') expireWorkDetails(item);
    forgetOpen();
    return;
  }
  const ended = event.type === 'command' && (event.status === 'done' || event.status === 'failed');
  if (!ended && event.type !== 'github') return;

  const listed = event.type === 'github' ? event.numbers : [event.number];
  const numbers = (Array.isArray(listed) ? listed : []).filter((n): n is number => typeof n === 'number');
  if (event.type === 'github' && event.merged === true) mergedOnGithub(repo, numbers);
  expireGithub(repo);
  expireItem(repo, numbers);
  for (const n of numbers) expireExploration(repo, n, { wait: true });
}

// What another domain changed, on the caches of the tablero (#832): the
// workspaces, on what the installation is ready for; a repo, on its sidebar.
onChange((change) => {
  if (change.type === 'workspaces') forgetReadiness();
  else if (change.forget) forgetGithub(change.repo);
  else expireGithub(change.repo, { wait: change.wait });
});
