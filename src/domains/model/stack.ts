import type { PullRequestStatus } from './types.js';
import { roninBranchOf } from '@platform/git/ronin-branch.js';
import type { BranchId, StackedPr } from './types.js';

export function branchIdOf(key: string): string {
  const github = /#(\d+)$/.exec(key);
  if (github) return github[1];
  return key
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// Placeholder slug — once slice titles are used for the branch name instead
// of the raw index, this and the regex below need to move to a slugify
// scheme instead of a fixed-format parse.
export function sliceBranch(issueNumber: BranchId, sliceIndex: number): string {
  return `ronin/${issueNumber}/slice-${sliceIndex + 1}`;
}

// The 'plan' task's branch — never opens a PR (its job is to rewrite the
// tracking issue's body, see prompts.ts), so it's the one ronin branch
// that never goes through the merge-time worktree cleanup in tick.ts.
export function planBranch(issueNumber: BranchId): string {
  return `ronin/${issueNumber}/plan`;
}

// The 'spike' task's branch — same reasoning as planBranch: only ever
// rewrites the issue body (see domains/develop/prompts.ts), never opens a PR, so its
// caller (processSpikeCandidate in tick.ts) is responsible for cleaning up
// the worktree itself, same as discoverAssignedSpecs does for planBranch.
export function spikeBranch(issueNumber: BranchId): string {
  return `ronin/${issueNumber}/spike`;
}

// The 'write-spec' task's branch: it does open a PR (the spec, as a draft),
// but that PR is a spec PR — merged by discoverAssignedSpecs once a human
// marks it ready — never a slice of a tracking issue.
export function specBranch(issueNumber: BranchId): string {
  return `ronin/${issueNumber}/spec`;
}

const SPEC_BRANCH_RE = /^ronin\/(\d+)\/spec$/;

// The issue a spec PR ronin wrote (/spec) came from, by its branch; null
// for any other branch, a spec a person wrote included.
export function issueFromSpecBranch(branch: string): number | null {
  const match = SPEC_BRANCH_RE.exec(branch);
  return match ? Number(match[1]) : null;
}

const ANY_SPEC_BRANCH_RE = /^ronin\/([a-z0-9-]+)\/spec$/;

// Whose a spec PR ronin wrote is, by its branch, on any tracker (#501, B7c):
// the GitHub issue's number (ronin/552/spec) or the work's key in lowercase
// (ronin/eng-12/spec); null for any other branch.
export function specIdFromBranch(branch: string): BranchId | null {
  const id = ANY_SPEC_BRANCH_RE.exec(branch)?.[1];
  if (id === undefined) return null;
  return /^\d+$/.test(id) ? Number(id) : id;
}

const SLICE_BRANCH_RE = /^ronin\/[a-z0-9-]+\/slice-(\d+)$/;

const SLICE_ISSUE_RE = /^ronin\/(\d+)\/slice-\d+$/;

// The issue a slice branch belongs to: `ronin/350/slice-1` → 350.
export function issueFromSliceBranch(branch: string): number | null {
  const match = roninBranchOf(branch).match(SLICE_ISSUE_RE);
  return match ? Number(match[1]) : null;
}

const WORK_SLICE_RE = /^ronin\/([a-z0-9-]+)\/slice-\d+$/;

// The id of the work a slice branch belongs to, on any tracker (#501, B6a):
// `ronin/350/slice-1` → '350', `ronin/eng-12/slice-2` → 'eng-12'. A branch
// the repository's rules renamed (#991) is read by ronin's name for it.
export function workBranchOf(branch: string): string | null {
  return WORK_SLICE_RE.exec(roninBranchOf(branch))?.[1] ?? null;
}

export function sliceIndexFromBranch(branch: string): number | null {
  const match = roninBranchOf(branch).match(SLICE_BRANCH_RE);
  return match ? Number(match[1]) - 1 : null;
}

// Slice branches are created as `ronin/<issue>/<slice-slug>` (see
// sliceBranch above), so an issue's open PRs are found by branch
// prefix out of the single batched list (see github.ts's
// listAllOpenRoninPrs) instead of a separate per-issue fetch — see
// docs/superpowers/specs/2026-08-01-pr-list-batching-design.md. Pure: no I/O,
// so it needs no mocking to test.
export function prsForIssue(allPrs: PullRequestStatus[], issueNumber: BranchId): PullRequestStatus[] {
  const prefix = `ronin/${issueNumber}/`;
  return allPrs.filter((pr) => roninBranchOf(pr.headRefName).startsWith(prefix));
}

// Ordena por índice de slice; descarta cualquier PR cuyo branch no matchee el
// patrón ronin/<issue>/slice-N (ej. el branch de la tarea 'plan') — no
// debería pasar en la práctica, pero mejor un PR ignorado que uno mal indexado.
export function toStackedPrs(prs: PullRequestStatus[]): StackedPr[] {
  return prs
    .flatMap((pr) => {
      const sliceIndex = sliceIndexFromBranch(pr.headRefName);
      return sliceIndex === null ? [] : [{ ...pr, sliceIndex }];
    })
    .sort((a, b) => a.sliceIndex - b.sliceIndex);
}

// El único PR elegible para intentar merge: el de menor índice, sin importar
// el estado de aprobación de los que están más arriba en el stack.
export function pickBottomPr(prs: StackedPr[]): StackedPr | null {
  if (prs.length === 0) return null;
  return prs.reduce((bottom, pr) => (pr.sliceIndex < bottom.sliceIndex ? pr : bottom));
}

// Branch base para arrancar la próxima slice: el ref raíz (main) para la
// primera, o el branch de la slice anterior para cualquier otra — así cada
// slice se apila en contenido sobre la anterior sin esperar a que mergee.
export function baseBranchFor(sliceIndex: number, issueNumber: BranchId, rootBaseRef: string): string {
  return sliceIndex === 0 ? rootBaseRef : sliceBranch(issueNumber, sliceIndex - 1);
}
