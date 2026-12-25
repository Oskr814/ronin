import { S, changed } from './store.js';
import { itemUrl } from './explorations.js';

// The file an item's Archivos shows whole (#1146), at a commit, and the line
// marked in it. It goes in the address (?file=&at=&line=): the link shows the
// same though more commits arrive, and the browser's Back closes it.

export interface Whole {
  path: string;
  sha: string;
  line?: number;
}

const SHA = /^[0-9a-f]{40}$/;

export const wholeOf = (key: string): Whole | null => S.whole[key] ?? null;

export function wholeFromQuery(query: URLSearchParams): Whole | null {
  const path = query.get('file');
  const sha = query.get('at');
  if (!path || !sha || !SHA.test(sha)) return null;

  const line = Number(query.get('line'));

  return { path, sha, ...(Number.isInteger(line) && line > 0 ? { line } : {}) };
}

// Its address, for a link that opens it in another tab of the browser.
export const wholeUrl = (key: string, whole: Whole): string => itemUrl(key, { doc: 'files', whole });

// From the changes, one more step in the browser's history; from another file
// or line, the same one: Back always goes to the changes.
export function openWhole(key: string, whole: Whole): void {
  const already = Boolean(S.whole[key]);
  S.whole[key] = whole;
  S.doc[key] = 'files';
  if (S.sel === key) {
    if (already) history.replaceState(history.state, '', itemUrl(key));
    else history.pushState({ whole: true }, '', itemUrl(key));
  }
  changed();
}

// `back`: the step it took in the history is undone too.
export function closeWhole(key: string, { back = false } = {}): void {
  if (!S.whole[key]) return;

  delete S.whole[key];
  if (S.sel === key) {
    if (back && (history.state as { whole?: boolean } | null)?.whole) history.back();
    else history.replaceState(null, '', itemUrl(key));
  }
  changed();
}
