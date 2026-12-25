import { BaseBranchPick, type PickedBase } from './BaseBranchPick.js';
import { RunPick, type PickedRun } from '@apps/dashboard/src/lib/run-pick.js';

export type { PickedBase, PickedRun };

// What Delegar a ronin asks besides its text: the branch to start from
// (#1040) and the agent and model to run with (#1137).
export function DelegatePick({
  item,
  repo,
  based = true,
  onBase,
  onRun,
}: {
  item: string;
  repo: string;
  // It starts from a branch: one that goes on with its open pull request doesn't (#1423).
  based?: boolean;
  onBase: (base: PickedBase) => void;
  onRun: (run: PickedRun | null) => void;
}) {
  return (
    <>
      {based && <BaseBranchPick item={item} repo={repo} onPick={onBase} />}
      <RunPick item={item} repo={repo} onPick={onRun} />
    </>
  );
}
