import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config, LABEL_STATES, type SpecStatus } from '../config/config.js';
import type { OwnApproval } from '../state/local-state.js';
import { gh, signed } from './gh-call.js';
import { ensureLabel } from './labels.js';
import { PR_LIST_LIMIT } from './snapshot.js';

export interface SpecPr {
  number: number;
  headRefName: string;
  isDraft: boolean;
}

// Discovery source of truth: a spec PR is ready for this runner once a
// human has assigned it to the `ronin` account (GitHub's native Assignees
// field, filtered server-side by `gh`) AND marked it ready for review.
// Still-draft PRs are excluded on purpose — the human can keep iterating on
// the spec without the agent touching it. Already in-progress/done ones are
// excluded so a spec PR is only ever picked up once. See docs/DESIGN.md §1.
// `approvals`: the ones given in ronin (#658), which start a spec like an
// approval on GitHub.
export async function listAssignedSpecPrs(approvals: Record<string, OwnApproval> = {}): Promise<SpecPr[]> {
  // As a GitHub App, only the spec PRs ronin opened: by their author.
  const app = (config.githubApp?.login ?? '').replace(/\[bot\]$/, '');
  const stdout = await gh([
    'pr',
    'list',
    ...(app ? ['--author', `app/${app}`] : ['--assignee', config.githubLogin]),
    '--state',
    'open',
    '--limit',
    String(PR_LIST_LIMIT),
    '--json',
    'number,isDraft,headRefName,headRefOid,labels,latestReviews',
  ]);
  const prs = JSON.parse(stdout) as RawSpecPr[];
  return specPrsToStart(app ? prs.filter((pr) => SPEC_PR_BRANCH_RE.test(pr.headRefName)) : prs, approvals);
}

type RawSpecPr = {
  number: number;
  isDraft: boolean;
  headRefName: string;
  headRefOid?: string;
  labels: Array<{ name: string }>;
  latestReviews?: Array<{ state: string }>;
};

// The go signal: a spec ronin wrote (/spec, its branch ronin/<issue>/spec)
// starts when a person approves it, draft or not (an older one may still be
// a draft); one a person wrote, when it's marked ready for review. Never one
// already taken. Exported for direct unit testing.
export function specPrsToStart(raw: RawSpecPr[], approvals: Record<string, OwnApproval> = {}): SpecPr[] {
  const approved = (pr: RawSpecPr) =>
    (pr.latestReviews ?? []).some((r) => r.state === 'APPROVED') || (Boolean(pr.headRefOid) && approvals[pr.number]?.sha === pr.headRefOid);
  return raw
    .filter((pr) => (SPEC_PR_BRANCH_RE.test(pr.headRefName) ? approved(pr) : !pr.isDraft))
    .filter((pr) => !taken(pr.labels))
    .map((pr) => ({ number: pr.number, headRefName: pr.headRefName, isDraft: pr.isDraft }));
}

// Already taken by the tick: started, done or blocked.
const taken = (labels: Array<{ name: string }>) =>
  labels.some((l) => l.name === LABEL_STATES['in-progress'] || l.name === LABEL_STATES.done || l.name === LABEL_STATES.blocked);

// A spec ronin wrote that a person merged by hand, without approving it
// first (#772): its work starts all the same, once. Exported for direct unit testing.
export function handMergedToStart(pr: { number: number; state: string; headRefName: string; labels: Array<{ name: string }> }): SpecPr | null {
  return pr.state === 'MERGED' && SPEC_PR_BRANCH_RE.test(pr.headRefName) && !taken(pr.labels)
    ? { number: pr.number, headRefName: pr.headRefName, isDraft: false }
    : null;
}

export async function handMergedSpecPr(prNumber: number): Promise<SpecPr | null> {
  const pr = JSON.parse(await gh(['pr', 'view', String(prNumber), '--json', 'number,state,headRefName,labels']));

  return handMergedToStart(pr);
}

// stack.ts's specBranch, repeated here: platform doesn't import domains.
// A GitHub issue's number, or a work's key of another tracker (eng-12, #501).
const SPEC_PR_BRANCH_RE = /^ronin\/[a-z0-9-]+\/spec$/;

// A draft out of draft: GitHub doesn't merge a draft.
export async function markPrReady(prNumber: number): Promise<void> {
  await gh(['pr', 'ready', String(prNumber)]);
}

// Swaps state labels on a spec PR, with the LABEL_STATES vocabulary a
// tracking issue's reflection uses (#501: the issue's labels come from the
// model by the outbox; a spec PR's are still written here). PRs and issues
// share the same underlying label set (a PR number is an issue number) — no
// collision risk in practice since a spec PR's number and its resulting
// tracking issue's number are always different numbers.
//
// Uses `gh issue edit`, not `gh pr edit`: `gh pr edit --add-label` on this
// org currently fails with a GraphQL error from a deprecated Projects
// (classic) field it queries internally, even though the mutation has
// nothing to do with project boards — found live, see docs/DESIGN.md §1.
// `gh issue edit` performs the identical label mutation without hitting
// that code path, since PRs and issues share the labels endpoint.
export async function setPrState(prNumber: number, next: SpecStatus): Promise<void> {
  const current = await gh(['pr', 'view', String(prNumber), '--json', 'labels']);
  const labels = (JSON.parse(current) as { labels: Array<{ name: string }> }).labels.map((l) => l.name);
  const staleStateLabels = Object.values(LABEL_STATES).filter((l) => labels.includes(l) && l !== LABEL_STATES[next]);

  await ensureLabel(LABEL_STATES[next]);
  const args = ['issue', 'edit', String(prNumber), '--add-label', LABEL_STATES[next]];
  for (const stale of staleStateLabels) args.push('--remove-label', stale);
  await gh(args);
}

// A spec PR can include more than one .md file under config.specDir — e.g.
// contoso's own convention pairs a specs/<name>-design.md with one or more
// plans/<name>.md. All of them are relevant context for slicing, not just
// whichever happens to sort first — found live against a real PR that had
// exactly this shape (a design doc + two plan docs).
export async function getSpecPathsFromPr(prNumber: number): Promise<string[]> {
  const stdout = await gh(['pr', 'diff', String(prNumber), '--name-only']);
  const files = stdout.trim().split('\n').filter(Boolean);
  const specFiles = files.filter((f) => f.startsWith(`${config.specDir}/`) && f.endsWith('.md'));
  if (specFiles.length === 0) {
    throw new Error(`PR #${prNumber} has no .md file under ${config.specDir} — can't tell which file(s) are the spec`);
  }
  return specFiles;
}

// Deliberately skips the human-approval gate that mergePullRequest enforces
// — this merges spec documentation, not product code. The human already
// signaled readiness by both assigning the runner label and marking the PR
// ready for review (undrafting it) — see docs/DESIGN.md §1.
export async function mergeSpecPr(prNumber: number): Promise<void> {
  // --merge, not --squash — see the note on mergePullRequest.
  await gh(['pr', 'merge', String(prNumber), '--merge']);
}

export async function commentOnSpecPr(prNumber: number, body: string): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'ronin-spec-pr-comment-'));
  const bodyFile = join(dir, 'body.md');
  try {
    await writeFile(bodyFile, signed(body), 'utf8');
    await gh(['pr', 'comment', String(prNumber), '--body-file', bodyFile]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
