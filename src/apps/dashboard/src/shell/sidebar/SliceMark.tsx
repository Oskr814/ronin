import { GhIcon } from '@apps/dashboard/src/lib/github.js';
import { Dot, RunDot } from '@apps/dashboard/src/lib/runs.js';
import type { Snapshot } from '@apps/dashboard/src/api.js';
import type { Item } from '../state.js';

export type Slice = NonNullable<Item['slices']>[number];

// An issue's slices where it shows as a group: two or more. A single one is
// the issue itself, whose row, page and PR already say how it stands.
export function groupSlices(issue: Pick<Item, 'slices'>): Slice[] {
  const slices = issue.slices ?? [];

  return slices.length > 1 ? slices : [];
}

// «1 de 4 slices mergeadas», null for an issue that isn't a group.
export function slicesFact(issue: Pick<Item, 'slices'>): string | null {
  const slices = groupSlices(issue);
  if (!slices.length) return null;

  return `${slices.filter((s) => s.status === 'merged').length} de ${slices.length} slices mergeadas`;
}

// The slice ronin works on now: the one of its issue's run going on. The
// run hangs on the issue, and the slice it implements has no PR yet: without
// this it'd read as pending while «Corriendo ahora» counts it.
export function workingSlice(issue: Item): number | null {
  const run = issue.lastRun;
  if (issue.status !== 'running' || run?.state !== 'running' || run.sliceIndex === undefined) return null;

  return run.sliceIndex;
}

// The page of one of an issue's slices: its issue in the tracker (#1002)
// or its PR. `id` is the open page's.
export const isSlicePage = (issue: Item, slice: Slice, id: string | null) =>
  id !== null && (slice.issue?.id === id || (slice.prNumber !== null && `${issue.repo}#${slice.prNumber}` === id));

// The issue and slice whose page `id` is, when it's one.
export function sliceOfPage(snap: Pick<Snapshot, 'items'> | null | undefined, id: string | null): { issue: Item; slice: Slice } | null {
  for (const issue of snap?.items ?? []) {
    const slice = issue.slices?.find((s) => isSlicePage(issue, s, id));
    if (slice) return { issue, slice };
  }

  return null;
}

// A slice, as one of a project's issues (IssueMark): the running dot while
// ronin works on it; its PR's icon while it has one open, or closed without
// merging; otherwise its issue's, open or done. One planned before #1002
// has no issue: the pending dot until it has a PR, then its PR's icon.
// `still`: its run spins somewhere else on the page (#519).
export function SliceMark({ slice, repo, working = false, still = false }: { slice: Slice; repo?: string; working?: boolean; still?: boolean }) {
  if (working) return <RunDot state="running" still={still} />;
  if (slice.issue && (slice.status === 'pending' || slice.status === 'merged'))
    return <GhIcon kind="issue" state={slice.status === 'merged' ? 'completed' : 'open'} repo={repo} />;
  if (slice.status === 'pending') return <Dot cls="pending" />;

  return <GhIcon kind="pr" state={slice.status === 'open' ? (slice.draft ? 'draft' : 'open') : slice.status} repo={repo} />;
}
