import type { PendingReview } from '@platform/github/github-as-user.js';

// Writing with the person's pending review on a PR (#504): the one the
// dashboard already keeps (files.ts's personFiles, read when Archivos or
// the decision bar opened), instead of asking GitHub for it again first,
// which took 700 ms of every decision and every comment into a review.
//
// It may be old: the person sent, discarded or started one on github.com
// meanwhile. Then GitHub says no, and if nothing was written yet it's read
// again and `use` runs once more with the one GitHub has now. Once something
// was written (`wrote` marks it), it isn't run again: a reason, a comment,
// would go twice.
//
// `known`: undefined when the dashboard doesn't have it, and then it's read
// first, as before.
export async function withPending<T>(
  known: PendingReview | null | undefined,
  read: () => Promise<PendingReview | null>,
  use: (pending: PendingReview | null, wrote: <R>(write: Promise<R>) => Promise<R>) => Promise<T>,
): Promise<T> {
  let written = false;
  const wrote = async <R>(write: Promise<R>): Promise<R> => {
    const done = await write;
    written = true;
    return done;
  };
  if (known === undefined) return use(await read(), wrote);

  try {
    return await use(known, wrote);
  } catch (error) {
    if (written) throw error;
    const now = await read();
    if ((now?.id ?? null) === (known?.id ?? null)) throw error;
    return use(now, wrote);
  }
}
