import { S, changed, queryClient } from './store.js';
import { api } from './api.js';
import { itemById } from './items.js';
import { loadDetail, reread } from './reading.js';

// The item someone looks at, up to date with its source: read there again
// when its page loads, and when the person comes back to it, unless it was
// asked for less than a minute ago. The page shows what it had meanwhile.

const FOCUS_MS = 60_000;

// When each item was last asked for, since the page loaded: the first time
// is its page loading, and later ones, coming back to it.
const askedAt = new Map<string, number>();

// A read that takes longer than this is said on the page, which goes on
// showing what it had: a quick one would only flicker.
export const SLOW_LOOK_MS = 2_000;
const slow = new Set<string>();
export const isSlowLook = (id: string): boolean => slow.has(id);

async function sayingSlow(id: string, reading: Promise<void>): Promise<void> {
  const timer = setTimeout(() => {
    slow.add(id);
    changed();
  }, SLOW_LOOK_MS);
  try {
    await reading;
  } finally {
    clearTimeout(timer);
    if (slow.delete(id)) changed();
  }
}

export async function look(id: string, now = Date.now()): Promise<void> {
  const item = itemById(id);
  if (!item || item.kind === 'other') return;

  const before = askedAt.get(id);
  const page = loadDetail(id);
  if (before !== undefined && now - before < FOCUS_MS) return page;

  askedAt.set(id, now);
  await sayingSlow(id, askSource(id, before === undefined ? 'open' : 'focus', page));
}

async function askSource(id: string, why: 'open' | 'focus', page: Promise<void>): Promise<void> {
  const asked = api<{ read: boolean }>(`/api/items/${encodeURIComponent(id)}/look`, { method: 'POST', body: JSON.stringify({ why }) });
  // It couldn't be asked (an older API, a cut): the page's own read says what's wrong, and the next look tries again.
  const [answer] = await Promise.all([asked.catch(() => null), page]);
  if (!answer) askedAt.delete(id);
  if (!answer?.read) return;

  // Its PR's files too, now if Archivos is shown (pages/item/files/model.ts's key).
  void queryClient.invalidateQueries({ queryKey: ['item-files', id] });
  await reread(id);
}

// Back on the tab or the window: the item open, if there's one.
function lookBack(): void {
  if (document.visibilityState !== 'visible' || !S.booted || S.login || !S.sel) return;
  // Its page is up to date for a while: nothing to ask, not even of the API.
  const last = askedAt.get(S.sel);
  if (last !== undefined && Date.now() - last < FOCUS_MS) return;

  void look(S.sel);
}

// Both: a tab shown again isn't always focused, nor a window focused was hidden.
export function watchFocus(): () => void {
  document.addEventListener('visibilitychange', lookBack);
  window.addEventListener('focus', lookBack);

  return () => {
    document.removeEventListener('visibilitychange', lookBack);
    window.removeEventListener('focus', lookBack);
  };
}
