import { S } from '@apps/dashboard/src/shell/state.js';
import { useQuery } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { client, ok } from '@apps/dashboard/src/api.js';
import type { PrFile } from './diff.js';
import { itemParam } from '../model.js';
import { usePrChanges } from './changes.js';

// A PR's commits in Archivos (#946): the PR's, and the changes asked of its
// companion (#898, part 6) not sent yet. Archivos shows the whole PR, or one
// of them read only.

export interface PrCommit {
  sha: string;
  subject: string;
  author: string;
  date: string;
}

export interface UnsentCommit {
  sha: string;
  subject: string;
  by: string;
  at: string;
  files: number;
}

export interface CommitsView {
  commits: PrCommit[];
  unsent: UnsentCommit[];
  more: boolean;
}

// The unsent ones together.
export const UNSENT = 'unsent';

// The PR's commits after one up to another (#955): what came since the
// person's last visit, as heads.ts's useSinceRange says.
const RANGE = /^(\w+)\.\.(\w+)$/;

// The commits a range takes, the oldest first; null when it isn't one, or
// one of its ends is no longer the PR's (a force-push).
export function rangeCommits(view: CommitsView, ref: string): PrCommit[] | null {
  const range = RANGE.exec(ref);
  if (!range) return null;

  const from = view.commits.findIndex((c) => c.sha === range[1]);
  const to = view.commits.findIndex((c) => c.sha === range[2]);

  return from >= 0 && to > from ? view.commits.slice(from + 1, to + 1) : null;
}

// Past this many commits, the menu has a filter.
export const FILTER_FROM = 10;

// The unsent ones as the changes say: a new one, one undone or sent reads the commits again.
// With the last action done: after a send there are none again, as before
// the changes were read, and that read of the commits is old (#1028).
function useUnsentSign(key: string, shown: boolean): string {
  const data = usePrChanges(key, shown).data;
  const unsent = (data?.changes ?? [])
    .filter((c) => c.status === 'done' && c.commitSha)
    .map((c) => c.commitSha!.slice(0, 7))
    .join();
  const last = data?.actions?.find((a) => a.status === 'done' || a.status === 'failed');

  return `${unsent}|${last?.id ?? ''}`;
}

export function useCommits(key: string, shown: boolean) {
  const sign = useUnsentSign(key, shown);

  return useQuery({
    queryKey: ['pr-commits', key, sign],
    placeholderData: (previous) => previous,
    queryFn: async (): Promise<CommitsView> => {
      const read = (await ok(client.api.items[':id'].commits.$get({ param: itemParam(key) }))) as Partial<CommitsView>;

      return { commits: read.commits ?? [], unsent: read.unsent ?? [], more: Boolean(read.more) };
    },
    enabled: shown,
    staleTime: 30_000,
  });
}

// A commit never changes; the unsent ones together, with each new one.
export function useCommitFiles(key: string, ref: string) {
  const sign = useUnsentSign(key, ref === UNSENT);

  return useQuery({
    queryKey: ['pr-commit-files', key, ref, ref === UNSENT ? sign : ''],
    queryFn: async () => ((await ok(client.api.items[':id'].commits.files.$get({ param: itemParam(key), query: { ref } }))) as { files: PrFile[] }).files,
    staleTime: Infinity,
  });
}

// Which one each item shows, while the page is open: none, the whole PR.
const chosen = new Map<string, string>();
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

// Where a commit was opened from (#1028): a change's thread in Archivos,
// which the whole PR scrolls back to when the commit closes.
export interface CommitFrom {
  path: string;
  thread: string;
}
const cameFrom = new Map<string, CommitFrom>();

export function chooseCommit(item: string, ref: string | null, from?: CommitFrom | null): void {
  // A commit takes the place of a file shown whole (#1146).
  if (ref) delete S.whole[item];
  if (ref) chosen.set(item, ref);
  else chosen.delete(item);
  if (ref && from) cameFrom.set(item, from);
  if (ref && from === null) cameFrom.delete(item);
  for (const fn of listeners) fn();
}

// The thread to go back to, once: taken when the whole PR shows again.
export function takeCameFrom(item: string): CommitFrom | null {
  const from = cameFrom.get(item) ?? null;
  cameFrom.delete(item);

  return from;
}

// The one chosen, while it's still there: sent or discarded, or gone with a
// force-push, Archivos goes back to the whole PR. A range, while its ends are.
// A commit can be chosen by its short SHA (the chat's line, the address):
// it's the one that starts with it.
export function useChosenCommit(item: string, view: CommitsView | undefined): string | null {
  const ref = useSyncExternalStore(subscribe, () => chosen.get(item) ?? null);
  if (!ref || !view) return null;
  if (ref === UNSENT) return view.unsent.length ? ref : null;
  if (RANGE.test(ref)) return rangeCommits(view, ref) ? ref : null;

  return fullSha(view, ref);
}

const SHORT_SHA = 7;

// The commit's whole SHA, from it or from its first characters.
export function fullSha(view: CommitsView, ref: string): string | null {
  if (ref.length < SHORT_SHA) return null;

  const found = [...view.unsent, ...view.commits].find((c) => c.sha === ref || c.sha.startsWith(ref));

  return found?.sha ?? null;
}

// What the address asks Archivos to show: `?commit=unsent`, the
// changes not sent yet, as the preview's chat links them, or `?commit=<sha>`.
// Taken once, and out of the address, so going back doesn't choose it again.
export function takeAddressCommit(item: string): void {
  const url = new URL(location.href);
  const ref = url.searchParams.get('commit');
  if (!ref) return;

  url.searchParams.delete('commit');
  history.replaceState(history.state, '', url);
  chooseCommit(item, ref, null);
}

// Where one is: its list, and its place in it.
export function placeOf(view: CommitsView, ref: string): { unsent: boolean; list: Array<{ sha: string }>; at: number } {
  const at = view.unsent.findIndex((c) => c.sha === ref);
  if (ref === UNSENT || at >= 0) return { unsent: true, list: view.unsent, at };

  return { unsent: false, list: view.commits, at: view.commits.findIndex((c) => c.sha === ref) };
}

// A commit's or a set's matches for the menu's filter: its subject, its SHA, who made or asked for it.
export const matches = (q: string, ...fields: string[]) => !q || fields.join(' ').toLowerCase().includes(q.trim().toLowerCase());
