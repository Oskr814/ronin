import { join } from 'node:path';
import { activeRepo } from '../agents/repo-context.js';
import { roninBranchOf } from './ronin-branch.js';

// Where each of ronin's checkouts goes on disk, and back from a directory's
// name to its branch (worktree.ts).

// Exported so callers that need to find an already-created worktree's files
// can derive the same path without duplicating the naming scheme.
// A branch the repository's rules renamed (#991) keeps the directory of
// ronin's name for it.
export function worktreeDirFor(branch: string): string {
  return join(activeRepo().worktreeBasePath, roninBranchOf(branch).replaceAll('/', '-'));
}

// External PRs are reviewed by commit SHA, not by branch name: a fork's head
// branch can collide with any local ref (including ronin's own in-flight
// branches, or the primary worktree's own checked-out `main`), and a
// re-review must always see the PR's *current* head, not whatever was
// checked out for a previous review of the same PR — see final review Fix 1,
// docs/superpowers/specs/2026-08-20-external-pr-review-design.md.
export function externalReviewWorktreeDirFor(prNumber: number): string {
  return join(activeRepo().worktreeBasePath, `external-pr-${prNumber}`);
}

const WORKTREE_DIR_RE = /^ronin-(\d+|[a-z][a-z0-9]*-\d+)-(.+)$/;

// Reconstructs the branch name from a worktree directory name — the exact
// inverse of worktreeDirFor's `branch.replaceAll('/', '-')`. Safe because
// every ronin branch has exactly this shape (ronin/<id>/<rest>, see
// stack.ts's sliceBranch/planBranch): the id is a GitHub issue's number or
// a tracker's key in lowercase, letters and its number (eng-12, #501 B1),
// so there's no ambiguity to resolve. Exported for direct unit testing.
export function branchFromWorktreeDirName(name: string): string | null {
  const match = name.match(WORKTREE_DIR_RE);
  return match ? `ronin/${match[1]}/${match[2]}` : null;
}
