import { activeRepo } from '../agents/repo-context.js';
import { memoized } from './run-memo.js';
import { gh, ghApi } from './gh-call.js';

const ensuredLabels = new Set<string>();

// GitHub rejects `--add-label` for a label that doesn't exist in the repo
// yet — unlike topics, labels aren't auto-created. `--force` makes this
// idempotent (create-or-update), and the in-process cache avoids repeating
// the call for a label already confirmed this tick.
// Per repo: the cron tick runs every repo at once in one process.
export async function ensureLabel(name: string): Promise<void> {
  const key = `${activeRepo().productRepo}:${name}`;
  if (ensuredLabels.has(key)) return;
  await gh(['label', 'create', name, '--force', '--color', 'ededed']);
  ensuredLabels.add(key);
}

// Once per issue in a tick's run, like getIssueBody.
export async function getIssueLabels(issueNumber: number): Promise<string[]> {
  return memoized(`issue-labels-${issueNumber}`, async () => {
    const stdout = await gh(['issue', 'view', String(issueNumber), '--json', 'labels']);
    return (JSON.parse(stdout) as { labels: Array<{ name: string }> }).labels.map((l) => l.name);
  });
}

export async function addIssueLabel(issueNumber: number, label: string): Promise<void> {
  await addIssueLabels(issueNumber, [label]);
}

// Several at once, in one call (#504): GitHub's REST API creates a label
// the repo doesn't have yet (gray, as ensureLabel's), so none is made sure
// of first. Delegating used to spend 1.7 s on that before the edit.
export async function addIssueLabels(issueNumber: number, labels: string[]): Promise<void> {
  await ghApi([
    'api',
    '-X',
    'POST',
    `repos/${activeRepo().productRepo}/issues/${issueNumber}/labels`,
    ...labels.flatMap((label) => ['-f', `labels[]=${label}`]),
  ]);
  for (const label of labels) ensuredLabels.add(`${activeRepo().productRepo}:${label}`);
}

export async function removeIssueLabel(issueNumber: number, label: string): Promise<void> {
  await gh(['issue', 'edit', String(issueNumber), '--remove-label', label]);
}

const ATTEMPT_LABEL_RE = /^ronin:attempts-(\d+)$/;

// Tracks how many fix attempts (review, e2e, rebase, or an issue-level
// transient exception) a PR or tracking issue has been through, as a label
// swap — same pattern as the state labels. See docs/BLOCKING.md for the
// limits this is checked against. `gh issue view` (not `gh pr view`) — PRs
// are issues under the hood and this label read is shared with plain
// tracking-issue numbers (see the issueErrorRetryLimit path in tick.ts),
// which aren't resolvable via `gh pr view`.
//
// Deliberately NOT used for the checks-pending wait (see tick.ts /
// local-state.ts) — that budget is large (tens of ticks) and a label swap
// every tick floods the issue's activity timeline with noise. This one stays
// label-based because its limits are small (2-3), so the escalation history
// staying visible on the issue is actually useful.
// The counter as `labels` show it: 0 without one.
export function attemptCountFromLabels(labels: string[]): number {
  const match = labels.map((l) => l.match(ATTEMPT_LABEL_RE)).find((m) => m !== null);
  return match ? Number(match[1]) : 0;
}
