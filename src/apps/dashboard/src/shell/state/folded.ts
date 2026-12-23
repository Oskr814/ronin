import { changed, S } from './store.js';

// The trackers' projects folded in the sidebar: only their row, without
// their issues. Remembered per browser; a new one starts unfolded.

const FOLDED_KEY = 'ronin-folded-projects';

try {
  const saved: unknown = JSON.parse(localStorage.getItem(FOLDED_KEY) ?? '[]');
  if (Array.isArray(saved)) S.folded = saved.filter((id): id is string => typeof id === 'string');
} catch {
  /* sin storage */
}

export function toggleFolded(id: string) {
  S.folded = S.folded.includes(id) ? S.folded.filter((other) => other !== id) : [...S.folded, id];
  try {
    localStorage.setItem(FOLDED_KEY, JSON.stringify(S.folded));
  } catch {
    /* sin storage */
  }
  changed();
}
