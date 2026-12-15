import { activeRepo } from '@platform/agents/repo-context.js';
import { config } from '@platform/config/config.js';
import { host } from '@platform/host/host.js';
import { remoteBranchExists } from '@platform/git/worktree.js';
import { log } from '@platform/logger.js';
import { activeCode } from '@domains/model/repo-code.js';
import type { PullRequestStatus, WorkTarget } from '@domains/model/types.js';
import { setWorkBase, workBase, type WorkBase } from '@domains/model/work-base.js';
import { launchConflictsWorker } from './conflicts.js';

// A work delegated on a branch other than the main one (#1040): its first
// change goes into that branch while it's in review, and the planner takes
// it as the work's root (planner/snapshot.ts). Each pass, before the
// planner, the tick looks at that branch:
//
// - Still there and not in the main branch: it notes where the work's
//   branch left it (its fork), which the rebase will cut at.
// - It landed (its change merged, the main branch has its last commit, or
//   the branch is gone): the work's open changes on it, or already moved by
//   the host when the branch went, go to the main branch, and each is rebased
//   there from its fork (develop/conflicts.ts), as Resolver conflictos does. The
//   work forgets its base, and from then on it's like any other.

export interface BaseLandingDeps {
  base: (target: WorkTarget) => Promise<WorkBase | null>;
  setBase: (target: WorkTarget, base: WorkBase | null) => Promise<void>;
  // How it landed, or null while it hasn't.
  landed: (branch: string, root: string) => Promise<'merged' | 'in-root' | 'gone' | null>;
  // Where the change's branch left the base, or null if it can't be told.
  forkOf: (head: string, base: string) => Promise<string | null>;
  retarget: (prNumber: number, base: string) => Promise<void>;
  rebase: (prNumber: number, landed: { branch: string; fork?: string }) => void;
}

// The work's open changes, with their bases as they are after this: the
// planner decides on them next.
// `name`: how the logs call the work (issue #12, APP-131).
export async function followWorkBase(
  target: WorkTarget,
  name: string,
  prs: PullRequestStatus[],
  deps: BaseLandingDeps = realDeps(),
): Promise<PullRequestStatus[]> {
  const base = await deps.base(target);
  if (!base) return prs;

  const root = rootBranch();
  const how = await deps.landed(base.branch, root);
  if (!how) {
    await noteFork(target, name, base, prs, deps);
    return prs;
  }

  // On the base, or on the main branch already: the host moves a change to
  // the base's own base when that branch is deleted on merge.
  const moving = prs.filter((p) => p.baseRefName === base.branch || p.baseRefName === root);
  for (const pr of moving) {
    if (pr.baseRefName !== root) await deps.retarget(pr.number, root);
    deps.rebase(pr.number, { branch: base.branch, ...(base.fork ? { fork: base.fork } : {}) });
  }
  await deps.setBase(target, null);
  log.info(`${name}: su rama base ${base.branch} llegó a ${root} (${how}); ${moving.map((p) => `#${p.number}`).join(', ') || 'ningún cambio'} pasa a ${root}`);

  return prs.map((p) => (p.baseRefName === base.branch ? { ...p, baseRefName: root } : p));
}

// Where the work's change on the base left it, as it is now: a rebase of the
// change onto a newer base moves it.
async function noteFork(target: WorkTarget, name: string, base: WorkBase, prs: PullRequestStatus[], deps: BaseLandingDeps): Promise<void> {
  const pr = prs.find((p) => p.baseRefName === base.branch);
  if (!pr) return;

  const fork = await deps.forkOf(pr.headRefName, base.branch).catch((error: unknown) => {
    log.error(`${name}: no se pudo ver dónde sale #${pr.number} de ${base.branch}`, error);
    return null;
  });
  if (fork && fork !== base.fork) await deps.setBase(target, { branch: base.branch, fork });
}

function rootBranch(): string {
  return (activeRepo().worktreeBaseRef ?? config.worktreeBaseRef).replace(/^origin\//, '');
}

const git = (args: string[]) => host().exec('git', args, { cwd: activeRepo().productRepoPath });

function realDeps(): BaseLandingDeps {
  return {
    base: workBase,
    setBase: setWorkBase,
    landed: async (branch, root) => {
      if (!(await remoteBranchExists(branch))) return 'gone';

      // Its change merged on the commit the branch is on now: a branch
      // that lives on (one picked among the long-lived ones) had others
      // merged before, which say nothing of this.
      const tip = (await git(['ls-remote', 'origin', `refs/heads/${branch}`])).stdout.split(/\s/)[0];
      const repo = await activeCode();
      const merged = await repo.code.listChanges(repo.project, { state: 'merged', branch, first: 5 });
      if (merged.some((c) => c.headSha === tip)) return 'merged';

      await git(['fetch', 'origin', root, branch]);
      const inRoot = await git(['merge-base', '--is-ancestor', `origin/${branch}`, `origin/${root}`]).then(
        () => true,
        () => false,
      );

      return inRoot ? 'in-root' : null;
    },
    forkOf: async (head, base) => {
      await git(['fetch', 'origin', head, base]);
      const { stdout } = await git(['merge-base', `origin/${head}`, `origin/${base}`]);

      return stdout.trim() || null;
    },
    retarget: async (prNumber, base) => {
      const repo = await activeCode();

      await repo.code.updateChange(repo.change(prNumber), { base });
    },
    rebase: (prNumber, landed) => launchConflictsWorker({ repo: activeRepo().productRepo, prNumber, landed }),
  };
}
