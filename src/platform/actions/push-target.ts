import { activeRepo } from '../agents/repo-context.js';
import { host } from '../host/host.js';
import { nameBranch } from '../git/branch-names.js';
import { remoteBranchOf, roninBranchOf } from '../git/ronin-branch.js';
import { ActionRefused, type RunScope } from './catalog.js';
import type { RunCheckout } from './executors.js';

// Where git.push puts the run's commit (#991): its branch as the repository
// calls it. On its first push, a branch of ronin the agent named with
// `git switch -c` to follow the repository's rules goes up with that name,
// and ronin keeps which of its branches it is (platform/git/branch-names.ts).
export async function pushTarget(scope: RunScope, checkout: RunCheckout): Promise<string> {
  const headRef = scope.headRef!;
  const current = remoteBranchOf(headRef);
  const local = await checkout.git(['rev-parse', '--abbrev-ref', 'HEAD']);
  if (local === headRef || local === current || local === 'HEAD') return current;

  const roninBranch = roninBranchOf(headRef);
  const first = scope.push?.mode === 'branch' && scope.push.remoteSha === null && current === roninBranch && roninBranch.startsWith('ronin/');
  // tone: keep, an answer to the agent.
  if (!first) throw new ActionRefused(`la rama ya está en el repositorio como "${current}": vuelve a ella con git switch "${current}"`);
  // With ronin's git, in its repo: the agent's checkout may not reach origin.
  const git = async (args: string[]) => (await host().exec('git', args, { cwd: checkout.repo })).stdout.trim();
  const valid = await git(['check-ref-format', '--branch', local]).then(
    () => true,
    () => false,
  );
  // tone: keep, an answer to the agent.
  if (!valid) throw new ActionRefused(`"${local}" no es un nombre de rama válido para git`);
  // tone: keep, an answer to the agent.
  if (await checkout.git(['ls-remote', '--heads', 'origin', `refs/heads/${local}`]))
    throw new ActionRefused(`ya hay una rama "${local}" en el repositorio: elige otro nombre`);

  await nameBranch(activeRepo().productRepo, roninBranch, local);

  return local;
}
