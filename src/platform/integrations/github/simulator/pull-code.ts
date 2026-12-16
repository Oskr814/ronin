import type { SimRecords } from './state-records.js';
import type { SimItem, SimPull } from './state-types.js';

// What a pull request changes, from the simulator's git (#1018): from
// where it meets its base (the base before the merge, once merged) to its
// head, or to an earlier commit of it. Without git there's no code: null.

export function pullBaseSha(sim: SimRecords, item: SimItem & { pull: SimPull }, head = item.pull.headSha): string | null {
  const { git } = sim;
  if (!git) return null;

  const { pull } = item;
  const base = pull.merged && pull.mergeCommitSha ? `${pull.mergeCommitSha}^1` : sim.repo(item.repo).branches.get(pull.base);

  return base ? git.mergeBase(item.repo, base, head) : null;
}

// The paths the pull request changes up to `head`; null without git.
export function pullPaths(sim: SimRecords, item: SimItem & { pull: SimPull }, head = item.pull.headSha): string[] | null {
  const from = pullBaseSha(sim, item, head);

  return sim.git && from ? sim.git.changedPaths(item.repo, from, head) : null;
}
