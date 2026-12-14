import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { activeRepo } from '../agents/repo-context.js';
import { memoized } from './run-memo.js';
import { gh, ghApi, signed } from './gh-call.js';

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

export async function createIssue(title: string, body: string, assignees: string[] = []): Promise<{ number: number; url: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'ronin-issue-'));
  const bodyFile = join(dir, 'body.md');
  try {
    await writeFile(bodyFile, signed(body), 'utf8');
    const stdout = await gh(['issue', 'create', '--title', title, '--body-file', bodyFile, ...assignees.flatMap((a) => ['--assignee', a])]);
    const url = stdout.trim();
    return { number: Number(url.split('/').pop()), url };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// Every issue (open or closed) with this label, with its body: only the
// one import of an exploration's proposals into the model (#970,
// domains/explorations/finding-issues.ts) reads it.
export async function listIssuesWithLabel(label: string): Promise<Array<{ number: number; body: string; state: string }>> {
  const stdout = await gh(['issue', 'list', '--state', 'all', '--label', label, '--limit', '1000', '--json', 'number,body,state']);
  return JSON.parse(stdout) as Array<{ number: number; body: string; state: string }>;
}

export async function commentOnIssue(issueNumber: number, body: string): Promise<void> {
  await ghApi(['api', `repos/${activeRepo().productRepo}/issues/${issueNumber}/comments`, '-f', `body=${signed(body)}`]);
}
