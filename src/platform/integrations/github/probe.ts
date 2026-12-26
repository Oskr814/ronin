import type { GithubClient } from './client.js';
import { runsPath, stateOf, type RestRun } from './code/ci.js';

// Whether something changed in a repository, as cheap as GitHub lets ask it
// (#503, #1293). Every question goes with the ETag of its last answer: when
// nothing changed, GitHub answers 304, which doesn't count against the limit.
//
// - The list: the first page of the repository's issues by updated (pull
//   requests included), or only of its pull requests when its issues are in
//   another tracker. Whatever changes one of them (a comment, a push, a
//   close) changes it.
// - An open pull request of the model: itself (a review, a merge, a
//   conflict) and the checks of its last commit, which don't touch it.
// - The releases, and the workflow runs of one's tag (#1476).
//
// What a probe says is only that something moved: whoever shows it reads it whole.

export interface ListProbe {
  // Whether it changed since `last`. Never the first time: there's nothing to compare with.
  changed: boolean;
  // The ones changed since, up to a page of them.
  numbers: number[];
  seen: ListSeen;
}

// The last answer's ETag, and when the last one in it had changed.
export interface ListSeen {
  etag: string | null;
  at: string | null;
}

export const NO_LIST: ListSeen = { etag: null, at: null };

const LIST = (repo: string, kind: 'issues' | 'pulls') => `/repos/${repo}/${kind}?state=all&sort=updated&direction=desc&per_page=30`;

export async function probeList(client: GithubClient, repo: string, last: ListSeen, kind: 'issues' | 'pulls'): Promise<ListProbe> {
  const page = await client.conditional<Array<{ number: number; updated_at: string }>>(LIST(repo, kind), last.etag);
  if (!page || page.etag === last.etag) return { changed: false, numbers: [], seen: last };

  const seen = { etag: page.etag, at: page.data[0]?.updated_at ?? last.at };
  if (last.etag === null) return { changed: false, numbers: [], seen };

  // One changed in the same second as the last one seen may be another.
  const numbers = page.data.filter((item) => last.at === null || item.updated_at >= last.at).map((item) => item.number);

  return { changed: true, numbers, seen };
}

// What was last seen of something: its ETag, and what of it matters.
interface Seen {
  etag: string | null;
  print: string;
}

export type CheckState = 'none' | 'pending' | 'success' | 'failure';

export interface ChangeSeen {
  pull: Seen | null;
  sha: string | null;
  runs: (Seen & { state: CheckState; startedAt: number | null; endedAt: number | null }) | null;
  statuses: (Seen & { state: CheckState }) | null;
}

export const NOTHING_SEEN: ChangeSeen = { pull: null, sha: null, runs: null, statuses: null };

export interface ChangeProbe {
  // Anything of it the dashboard shows moved.
  changed: boolean;
  // What the planner waits for moved: the pull request, or its checks as a whole.
  decides: boolean;
  open: boolean;
  checks: CheckState;
  seen: ChangeSeen;
}

interface PullAnswer {
  state: string;
  merged?: boolean;
  draft?: boolean;
  title: string;
  mergeable?: boolean | null;
  mergeable_state?: string;
  updated_at: string;
  head: { sha: string };
  base: { ref: string };
}

interface RunsAnswer {
  check_runs: Array<{ name: string; status: string; conclusion: string | null; started_at?: string | null; completed_at?: string | null }>;
}

interface StatusAnswer {
  statuses: Array<{ context: string; state: string }>;
}

const PASSED = new Set(['success', 'neutral', 'skipped']);

const pullPrint = (pr: PullAnswer) =>
  JSON.stringify([pr.state, pr.merged ?? false, pr.draft ?? false, pr.title, pr.mergeable ?? null, pr.mergeable_state ?? '', pr.updated_at, pr.base.ref]);

function runsSeen(data: RunsAnswer, etag: string | null): NonNullable<ChangeSeen['runs']> {
  const runs = data.check_runs;
  const times = (at: 'started_at' | 'completed_at') => runs.flatMap((r) => (r[at] ? [Date.parse(r[at])] : []));
  const pending = runs.some((r) => r.status !== 'completed');
  const state = !runs.length ? 'none' : pending ? 'pending' : runs.every((r) => PASSED.has(r.conclusion ?? '')) ? 'success' : 'failure';
  const [started, ended] = [times('started_at'), times('completed_at')];

  return {
    etag,
    print: runs
      .map((r) => `${r.name}:${r.status}:${r.conclusion ?? ''}`)
      .sort()
      .join('\n'),
    state,
    startedAt: started.length ? Math.min(...started) : null,
    endedAt: !pending && ended.length ? Math.max(...ended) : null,
  };
}

function statusesSeen(data: StatusAnswer, etag: string | null): NonNullable<ChangeSeen['statuses']> {
  const states = data.statuses.map((s) => s.state);
  const state = !states.length ? 'none' : states.includes('pending') ? 'pending' : states.every((s) => s === 'success') ? 'success' : 'failure';

  return {
    etag,
    print: data.statuses
      .map((s) => `${s.context}:${s.state}`)
      .sort()
      .join('\n'),
    state,
  };
}

function together(states: CheckState[]): CheckState {
  for (const state of ['pending', 'failure', 'success'] as const) if (states.includes(state)) return state;

  return 'none';
}

export const checksOf = (seen: ChangeSeen): CheckState => together([seen.runs?.state ?? 'none', seen.statuses?.state ?? 'none']);

// One open pull request. Its checks are asked for while they may still move:
// on a new commit, until they end, and once more whenever the pull request
// itself moves (one run again).
export async function probeChange(client: GithubClient, repo: string, number: number, last: ChangeSeen, opts: { checks?: boolean } = {}): Promise<ChangeProbe> {
  const answer = await client.conditional<PullAnswer>(`/repos/${repo}/pulls/${number}`, last.pull?.etag ?? null);
  const pull = answer ? { etag: answer.etag, print: pullPrint(answer.data) } : last.pull;
  const sha = answer ? answer.data.head.sha : last.sha;
  const open = answer ? answer.data.state === 'open' : true;
  const pushed = sha !== last.sha;
  const had = pushed ? { runs: null, statuses: null } : last;
  const moving = pushed || Boolean(answer) || ['pending', 'none'].includes(checksOf(last)) || opts.checks === true;

  let { runs, statuses } = had;
  if (open && sha && moving) {
    const at = `/repos/${repo}/commits/${sha}`;
    const [newRuns, newStatuses] = await Promise.all([
      client.conditional<RunsAnswer>(`${at}/check-runs?per_page=100`, had.runs?.etag ?? null),
      client.conditional<StatusAnswer>(`${at}/status?per_page=100`, had.statuses?.etag ?? null),
    ]);
    if (newRuns) runs = runsSeen(newRuns.data, newRuns.etag);
    if (newStatuses) statuses = statusesSeen(newStatuses.data, newStatuses.etag);
  }

  const seen: ChangeSeen = { pull, sha, runs, statuses };
  const known = last.pull !== null;
  const pullMoved = pushed || pull?.print !== last.pull?.print;
  const checksMoved = runs?.print !== last.runs?.print || statuses?.print !== last.statuses?.print;

  return {
    changed: known && (pullMoved || checksMoved),
    decides: known && (pullMoved || checksOf(seen) !== checksOf(last)),
    open,
    checks: checksOf(seen),
    seen,
  };
}

export interface ReleasesSeen {
  etag: string | null;
  print: string | null;
}

export const NO_RELEASES: ReleasesSeen = { etag: null, print: null };

export interface ReleasesProbe {
  // Whether there's one more or one less since `last`, or it's the first
  // time: whoever asks knows which ones it has.
  changed: boolean;
  // The last ones published, only when it changed.
  releases: Array<{ tag: string; publishedAt: Date }>;
  seen: ReleasesSeen;
}

const RELEASES_FIRST = 30;

// The published releases. What else moves in one (its files' downloads, its
// notes) isn't a change.
export async function probeReleases(client: GithubClient, repo: string, last: ReleasesSeen): Promise<ReleasesProbe> {
  const answer = await client.conditional<Array<{ tag_name: string; draft: boolean; published_at: string | null }>>(
    `/repos/${repo}/releases?per_page=${RELEASES_FIRST}`,
    last.etag,
  );
  if (!answer) return { changed: false, releases: [], seen: last };

  const releases = answer.data.flatMap((r) => (r.draft || !r.published_at ? [] : [{ tag: r.tag_name, publishedAt: new Date(r.published_at) }]));
  const seen = { etag: answer.etag, print: releases.map((r) => r.tag).join('\n') };

  return seen.print === last.print ? { changed: false, releases: [], seen } : { changed: true, releases, seen };
}

export interface RunsSeen {
  etag: string | null;
  state: CheckState | null;
}

export const NO_RUNS: RunsSeen = { etag: null, state: null };

export interface RunsProbe {
  // Whether they go another way as a whole since `last`, or it's the first time.
  changed: boolean;
  state: CheckState;
  seen: RunsSeen;
}

// The workflow runs of a release's tag, on the commit it was published with.
export async function probeRuns(client: GithubClient, repo: string, { tag, sha }: { tag: string; sha: string }, last: RunsSeen): Promise<RunsProbe> {
  const answer = await client.conditional<{ workflow_runs: RestRun[] }>(runsPath(repo, tag), last.etag);
  if (!answer) return { changed: false, state: last.state ?? 'none', seen: last };

  const states = answer.data.workflow_runs.filter((run) => run.head_sha === sha).map(stateOf);
  const state = together(states.map((s) => (s === 'skipped' ? 'success' : s)));

  return { changed: state !== last.state, state, seen: { etag: answer.etag, state } };
}
