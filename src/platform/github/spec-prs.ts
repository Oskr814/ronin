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

// A spec's pull request as GitHub has it now: what tells whether it starts.
export interface RawSpecPr {
  number: number;
  // OPEN, MERGED or CLOSED; a listing of open ones leaves it out.
  state?: string;
  isDraft: boolean;
  headRefName: string;
  headRefOid?: string;
  latestReviews?: Array<{ state: string }>;
}

// The spec PRs handed to ronin, by their numbers: which ones is the model's
// (#970, domains/model/pr-flags.ts), no longer an assignee or a label. One
// `gh pr view` each, and none while nothing waits. One that can't be read
// is left for the next tick.
export async function viewSpecPrs(numbers: number[]): Promise<RawSpecPr[]> {
  const read = await Promise.all(
    numbers.map((n) =>
      gh(['pr', 'view', String(n), '--json', 'number,state,isDraft,headRefName,headRefOid,latestReviews'])
        .then((stdout) => JSON.parse(stdout) as RawSpecPr)
        .catch(() => null),
    ),
  );

  return read.filter((pr) => pr !== null);
}

// The go signal: a spec ronin wrote (/spec, its branch ronin/<issue>/spec)
// starts when a person approves it, draft or not (an older one may still be
// a draft); one a person wrote, when it's marked ready for review. Only open
// ones: whether it was taken already is the model's, and the caller's.
// `approvals`: the ones given in ronin (#658), which start a spec like an
// approval on GitHub. Exported for direct unit testing.
export function specPrsToStart(raw: RawSpecPr[], approvals: Record<string, OwnApproval> = {}): SpecPr[] {
  const approved = (pr: RawSpecPr) =>
    (pr.latestReviews ?? []).some((r) => r.state === 'APPROVED') || (Boolean(pr.headRefOid) && approvals[pr.number]?.sha === pr.headRefOid);
  return raw
    .filter((pr) => (pr.state ?? 'OPEN') === 'OPEN')
    .filter((pr) => (SPEC_PR_BRANCH_RE.test(pr.headRefName) ? approved(pr) : !pr.isDraft))
    .map((pr) => ({ number: pr.number, headRefName: pr.headRefName, isDraft: pr.isDraft }));
}

// A spec ronin wrote that a person merged by hand, without approving it
// first (#772): its work starts all the same, once (the model says whether
// it did). Exported for direct unit testing.
export function handMergedToStart(pr: { number: number; state?: string; headRefName: string }): SpecPr | null {
  return pr.state === 'MERGED' && SPEC_PR_BRANCH_RE.test(pr.headRefName) ? { number: pr.number, headRefName: pr.headRefName, isDraft: false } : null;
}

export async function handMergedSpecPr(prNumber: number): Promise<SpecPr | null> {
  const pr = JSON.parse(await gh(['pr', 'view', String(prNumber), '--json', 'number,state,headRefName']));

  return handMergedToStart(pr);
}

// stack.ts's specBranch, repeated here: platform doesn't import domains.
// A GitHub issue's number, or a work's key of another tracker (eng-12, #501).
const SPEC_PR_BRANCH_RE = /^ronin\/[a-z0-9-]+\/spec$/;

// The state a spec PR's labels say, before the model kept it (#970).
export function specStateOfLabels(labels: string[]): SpecStatus | null {
  return (Object.keys(LABEL_STATES) as SpecStatus[]).find((state) => labels.includes(LABEL_STATES[state])) ?? null;
}

// The spec PRs as GitHub had them before the model (#970), read once per
// repo to bring them into it: the open ones assigned to ronin's account
// (as a GitHub App, which can't be assigned, the ones it wrote, by their
// author), handed to it (`ready`) unless a state label says how they went;
// and of `others` (the pull requests of the spec conversations still
// open), the ones with a state label.
export async function legacySpecPrStates(others: number[]): Promise<Map<number, SpecStatus>> {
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
    'number,headRefName,labels',
  ]);
  const listed = JSON.parse(stdout) as Array<{ number: number; headRefName: string; labels: Array<{ name: string }> }>;
  const states = new Map<number, SpecStatus>();
  for (const pr of app ? listed.filter((p) => SPEC_PR_BRANCH_RE.test(p.headRefName)) : listed) {
    states.set(pr.number, specStateOfLabels(pr.labels.map((l) => l.name)) ?? 'ready');
  }
  for (const n of others.filter((o) => !states.has(o))) {
    const view = JSON.parse(await gh(['pr', 'view', String(n), '--json', 'labels'])) as { labels: Array<{ name: string }> };
    const state = specStateOfLabels(view.labels.map((l) => l.name));
    if (state) states.set(n, state);
  }

  return states;
}

// A draft out of draft: GitHub doesn't merge a draft.
export async function markPrReady(prNumber: number): Promise<void> {
  await gh(['pr', 'ready', String(prNumber)]);
}

// A spec PR's state labels, as the reflection of its state in the model
// (#970): nothing reads them. With the LABEL_STATES vocabulary a tracking
// issue's reflection uses. PRs and issues share the same underlying label
// set (a PR number is an issue number) — no collision risk in practice
// since a spec PR's number and its resulting tracking issue's number are
// always different numbers.
//
// Uses `gh issue edit`, not `gh pr edit`: `gh pr edit --add-label` on this
// org currently fails with a GraphQL error from a deprecated Projects
// (classic) field it queries internally, even though the mutation has
// nothing to do with project boards — found live, see docs/DESIGN.md §1.
// `gh issue edit` performs the identical label mutation without hitting
// that code path, since PRs and issues share the labels endpoint.
export async function reflectSpecPrState(prNumber: number, next: SpecStatus): Promise<void> {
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
// signaled readiness by approving it, or marking ready for review one they
// wrote — see docs/DESIGN.md §1.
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
