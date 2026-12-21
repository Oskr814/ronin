import { BaseBranchPick, type PickedBase } from './BaseBranchPick.js';
import { RunPick, type PickedRun } from '@apps/dashboard/src/lib/run-pick.js';

export type { PickedBase, PickedRun };

// What Delegar a ronin asks besides its text: the branch to start from
// (#1040) and the agent and model to run with (#1137).
export function DelegatePick({
  item,
  repo,
  onBase,
  onRun,
}: {
  item: string;
  repo: string;
  onBase: (base: PickedBase) => void;
  onRun: (run: PickedRun | null) => void;
}) {
  return (
    <>
      <BaseBranchPick item={item} repo={repo} onPick={onBase} />
      <RunPick item={item} repo={repo} onPick={onRun} />
    </>
  );
}
