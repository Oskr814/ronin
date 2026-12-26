import type { Access } from '@domains/access/types.js';
import { freshDetail } from '../detail.js';
import { freshFiles } from '../files.js';
import { itemRef } from './context.js';

// Someone looks at an item: what may differ from its source (its state, its
// checks, its comments) is read again there, whatever the periodic queries or
// a webhook said. The page shows what was kept meanwhile, and asks for the
// new read once this answers.
//
// - `open`: its page was loaded, or loaded again. Always read, unless it was
//   a moment ago (two tabs, a double click).
// - `focus`: the person came back to it. Read only if its last read, whoever
//   asked for it, is older than a minute.

export type Look = 'open' | 'focus';

export const MAX_AGE_MS: Record<Look, number> = { open: 5_000, focus: 60_000 };

// `read`: whether there was a new read, for the page to ask for it. Null for what isn't an item.
export async function lookAt(access: Access, id: string, look: Look): Promise<{ read: boolean } | null> {
  const ctx = await itemRef(access, id);
  if (!ctx) return null;

  const maxAgeMs = MAX_AGE_MS[look];
  const pr = ctx.ref.kind === 'pr' ? ctx.ref.number : ctx.ref.pr;
  const reads = await Promise.all([
    // Its files that can't be read say so in Archivos: they don't fail its page's.
    pr === undefined ? false : freshFiles(ctx.entry, pr, maxAgeMs).catch(() => false),
    freshDetail(ctx.entry, ctx.ref, maxAgeMs, ctx.changedSince),
  ]);

  return { read: reads.some(Boolean) };
}
