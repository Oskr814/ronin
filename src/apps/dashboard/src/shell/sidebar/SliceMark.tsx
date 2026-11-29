import { GhIcon } from '@apps/dashboard/src/lib/github.js';
import { Dot } from '@apps/dashboard/src/lib/runs.js';
import type { Item } from '../state.js';

export type Slice = NonNullable<Item['slices']>[number];
// A slice: its PR's icon, or the pending dot while it has none.
export const SliceMark = ({ slice, repo }: { slice: Slice; repo?: string }) =>
  slice.status === 'pending' ? (
    <Dot cls="pending" />
  ) : (
    <GhIcon kind="pr" state={slice.status === 'open' ? (slice.draft ? 'draft' : 'open') : slice.status} repo={repo} />
  );
