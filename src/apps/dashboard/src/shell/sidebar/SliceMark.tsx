import { GhIcon } from '@apps/dashboard/src/lib/github.js';
import { Dot, RunDot } from '@apps/dashboard/src/lib/runs.js';
import type { Item } from '../state.js';

export type Slice = NonNullable<Item['slices']>[number];

// The slice ronin works on now: the one of its issue's run going on. The
// run hangs on the issue, and the slice it implements has no PR yet: without
// this it'd read as pending while «Corriendo ahora» counts it.
export function workingSlice(issue: Item): number | null {
  const run = issue.lastRun;
  if (issue.status !== 'running' || run?.state !== 'running' || run.sliceIndex === undefined) return null;

  return run.sliceIndex;
}

// A slice: its PR's icon, the running dot while ronin works on it, or the
// pending dot while it has no PR.
export const SliceMark = ({ slice, repo, working = false }: { slice: Slice; repo?: string; working?: boolean }) =>
  working ? (
    <RunDot state="running" />
  ) : slice.status === 'pending' ? (
    <Dot cls="pending" />
  ) : (
    <GhIcon kind="pr" state={slice.status === 'open' ? (slice.draft ? 'draft' : 'open') : slice.status} repo={repo} />
  );
