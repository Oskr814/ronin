import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { roninAssignable } from './assignable.js';
import { config, LABEL_MANAGED, LABEL_STATES, type SpecStatus } from '../config/config.js';
import type { ExternalRef } from '../integrations/contract/common.js';
import { activeRepo } from '../agents/repo-context.js';
import { memoized } from './run-memo.js';
import { gh, ghApi, signed } from './gh-call.js';
import { ensureLabel } from './labels.js';
import { ISSUE_LIST_LIMIT, issuesByLabel } from './snapshot.js';

// Who an issue is assigned to, read fresh.
export async function getIssueAssignees(issueNumber: number): Promise<string[]> {
  const raw = JSON.parse(await ghApi(['api', `repos/${activeRepo().productRepo}/issues/${issueNumber}`])) as { assignees?: Array<{ login: string }> };
  return (raw.assignees ?? []).map((a) => a.login);
}

// Open or closed, and why it closed: COMPLETED (done, e.g. by its PR's
// merge) or NOT_PLANNED. Through the REST API: the runner's gh (2.45) has
// no stateReason in `issue view --json`.
export async function getIssueState(issueNumber: number): Promise<{ state: 'OPEN' | 'CLOSED'; stateReason: string }> {
  const raw = JSON.parse(await ghApi(['api', `repos/${activeRepo().productRepo}/issues/${issueNumber}`])) as { state: string; state_reason?: string | null };
  return { state: raw.state.toUpperCase() as 'OPEN' | 'CLOSED', stateReason: (raw.state_reason ?? '').toUpperCase() };
}

// Once per issue in a tick's run (#370): the steps of an issue used to read
// it again each (its slices, its PRs, what's left). A write empties the
// memo, so after setIssueBody it's read again (run-memo.ts).
// Its title, description and page, as an agent reads it in its prompt (#772).
export async function getIssueText(issueNumber: number): Promise<{ title: string; body: string; url: string }> {
  const raw = JSON.parse(await ghApi(['api', `repos/${activeRepo().productRepo}/issues/${issueNumber}`])) as {
    title: string;
    body?: string | null;
    html_url: string;
  };
  return { title: raw.title, body: raw.body ?? '', url: raw.html_url };
}

export async function getIssueBody(issueNumber: number): Promise<string> {
  return memoized(`issue-body-${issueNumber}`, async () => {
    const stdout = await gh(['issue', 'view', String(issueNumber), '--json', 'body']);
    return (JSON.parse(stdout) as { body: string }).body;
  });
}

export async function setIssueBody(issueNumber: number, body: string): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'ronin-issue-body-'));
  const bodyFile = join(dir, 'body.md');
  try {
    await writeFile(bodyFile, body, 'utf8');
    await gh(['issue', 'edit', String(issueNumber), '--body-file', bodyFile]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export interface TrackingIssue {
  // The number of the active repo's issue on GitHub; null for a work of
  // another tracker (#501, B6a), which `work` names.
  number: number | null;
  title: string;
  url: string;
  labels: string[];
  // The work it is in the model, on any tracker: its issue's ref and the
  // key people call it by (ENG-12). Without it, the issue `number`.
  work?: { ref: ExternalRef; key: string };
  // Its work's id in the model, when the tick took it from there: what
  // its runs record (#501, B6b).
  workId?: string;
}

// GraphQL, not `gh issue list --label` (issuesByLabel): its two labels
// are both required here, while GraphQL's `labels` takes any of them.
export async function listTrackingIssues(state: SpecStatus, issueState: 'open' | 'closed' = 'open'): Promise<TrackingIssue[]> {
  const issues = await issuesByLabel(LABEL_STATES[state], issueState);
  return issues.filter((issue) => issue.labels.includes(LABEL_MANAGED)).map(({ number, title, url, labels }) => ({ number, title, url, labels }));
}

// Every open issue ronin manages, whatever its state label: the planner
// takes the ones in progress from the model (#501, §8 step 3), and their
// labels (issue-fix, stack-prs) from here.
export async function listManagedIssues(): Promise<TrackingIssue[]> {
  const issues = await issuesByLabel(LABEL_MANAGED, 'open');
  return issues.map(({ number, title, url, labels }) => ({ number, title, url, labels }));
}

export async function createTrackingIssue(title: string, body: string): Promise<{ number: number; url: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'ronin-issue-'));
  const bodyFile = join(dir, 'body.md');
  try {
    await writeFile(bodyFile, signed(body), 'utf8');
    await ensureLabel(LABEL_MANAGED);
    await ensureLabel(LABEL_STATES.ready);
    const stdout = await gh(['issue', 'create', '--title', title, '--body-file', bodyFile, '--label', LABEL_MANAGED, '--label', LABEL_STATES.ready]);
    const url = stdout.trim();
    const number = Number(url.split('/').pop());
    return { number, url };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export interface BugIssue {
  number: number;
  title: string;
}

// Discovery source of truth for the direct-issue-intake path: any issue is
// ready for this runner once a human has assigned it to the `ronin` account
// (GitHub's native Assignees field, filtered server-side by `gh`) — no label
// required, no draft/ready step like a spec PR has, since a GitHub issue has
// no draft state. Already-managed issues (label `ronin` present) or already
// in a tracked state (ready/in-progress/blocked/done) are excluded so an
// issue is only ever picked up once — mirrors listAssignedSpecPrs's filter
// above. See docs/superpowers/specs/2026-07-28-bug-issue-intake-design.md
// (original design, since generalized from bug-only intake to any assigned
// issue — clarity is now judged per-issue by the agent itself, see
// domains/develop/slices/prompts.ts's 'fix-issue' prompt).
export async function listAssignedIssues(): Promise<BugIssue[]> {
  // A GitHub App can't be assigned: what's handed to it is delegated (#610).
  if (!roninAssignable()) return [];
  const stdout = await gh([
    'issue',
    'list',
    '--assignee',
    config.githubLogin,
    '--state',
    'open',
    '--limit',
    String(ISSUE_LIST_LIMIT),
    '--json',
    'number,title,labels',
  ]);
  const raw = JSON.parse(stdout) as Array<{ number: number; title: string; labels: Array<{ name: string }> }>;
  return raw
    .filter((issue) => !issue.labels.some((l) => l.name === LABEL_MANAGED))
    .filter((issue) => !issue.labels.some((l) => l.name === LABEL_STATES['in-progress'] || l.name === LABEL_STATES.done || l.name === LABEL_STATES.blocked))
    .map((issue) => ({ number: issue.number, title: issue.title }));
}

// Discovery source for the `/spike` command (see spike.ts): every open issue
// not yet in ronin's normal pipeline, regardless of assignee — unlike
// listAssignedIssues above, /spike is meant to run *before* an issue is
// handed off, so there's no --assignee filter here. Same LABEL_MANAGED
// exclusion as listAssignedIssues: once an issue is ronin-managed, it's
// tracked by the main pipeline instead and /spike no longer applies to it.
// All of them: without --limit gh stops at 30, and the issues past those
// were never looked at. When each was last updated, so the caller reads the
// comments of only the ones that moved (see spike.ts's findIssueCommands).
export async function listOpenUnmanagedIssues(): Promise<Array<BugIssue & { updatedAt: string }>> {
  const stdout = await gh(['issue', 'list', '--state', 'open', '--limit', String(ISSUE_LIST_LIMIT), '--json', 'number,title,labels,updatedAt']);
  const raw = JSON.parse(stdout) as Array<{ number: number; title: string; labels: Array<{ name: string }>; updatedAt: string }>;
  return raw
    .filter((issue) => !issue.labels.some((l) => l.name === LABEL_MANAGED))
    .map((issue) => ({ number: issue.number, title: issue.title, updatedAt: issue.updatedAt }));
}

// An issue's or a PR's assignees, added (a PR is an issue under the hood).
export async function addIssueAssignees(number: number, assignees: string[]): Promise<void> {
  await ghApi(['api', '-X', 'POST', `repos/${activeRepo().productRepo}/issues/${number}/assignees`, ...assignees.flatMap((a) => ['-f', `assignees[]=${a}`])]);
}

// Closes an issue as "not planned", leaving `comment` on it first. False,
// with nothing posted, when it was already closed. REST rather than `gh issue
// close`/`comment`, same reason as setPrState: those go through the GraphQL
// path that trips over Projects (classic).
export async function closeIssueNotPlanned(issueNumber: number, comment: string): Promise<boolean> {
  const path = `repos/${activeRepo().productRepo}/issues/${issueNumber}`;
  const { state } = JSON.parse(await ghApi(['api', path])) as { state: string };
  if (state !== 'open') return false;
  await ghApi(['api', '--method', 'POST', `${path}/comments`, '-f', `body=${signed(comment)}`]);
  await ghApi(['api', '--method', 'PATCH', path, '-f', 'state=closed', '-f', 'state_reason=not_planned']);
  return true;
}

export async function createIssue(title: string, body: string, labels: string[], assignees: string[] = []): Promise<{ number: number; url: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'ronin-issue-'));
  const bodyFile = join(dir, 'body.md');
  try {
    await writeFile(bodyFile, signed(body), 'utf8');
    for (const label of labels) await ensureLabel(label);
    const stdout = await gh([
      'issue',
      'create',
      '--title',
      title,
      '--body-file',
      bodyFile,
      ...labels.flatMap((l) => ['--label', l]),
      ...assignees.flatMap((a) => ['--assignee', a]),
    ]);
    const url = stdout.trim();
    return { number: Number(url.split('/').pop()), url };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Every issue (open or closed) with this label, with its body — how
// exploration finds the issue it already opened for a finding.
export async function listIssuesWithLabel(label: string): Promise<Array<{ number: number; body: string; state: string }>> {
  const stdout = await gh(['issue', 'list', '--state', 'all', '--label', label, '--limit', '1000', '--json', 'number,body,state']);
  return JSON.parse(stdout) as Array<{ number: number; body: string; state: string }>;
}

export async function commentOnIssue(issueNumber: number, body: string): Promise<void> {
  await ghApi(['api', `repos/${activeRepo().productRepo}/issues/${issueNumber}/comments`, '-f', `body=${signed(body)}`]);
}
