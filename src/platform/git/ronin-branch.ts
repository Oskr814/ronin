import { activeRepo } from '../agents/repo-context.js';
import { remoteBranchName, roninBranchName } from './branch-names.js';

// The names of branch-names.ts, in the repo of the current context (#991).
// Outside one (a pure test), the name as it is.

function currentRepo(): string | null {
  try {
    return activeRepo().productRepo;
  } catch {
    return null;
  }
}

// ronin's name of a branch read from the repository.
export function roninBranchOf(branch: string, repo = currentRepo()): string {
  return repo ? roninBranchName(repo, branch) : branch;
}

// What the repository calls one of ronin's branches.
export function remoteBranchOf(roninBranch: string, repo = currentRepo()): string {
  return repo ? remoteBranchName(repo, roninBranch) : roninBranch;
}

// Whether a branch read from the repository is one of ronin's.
export function isRoninBranch(branch: string): boolean {
  return roninBranchOf(branch).startsWith('ronin/');
}
