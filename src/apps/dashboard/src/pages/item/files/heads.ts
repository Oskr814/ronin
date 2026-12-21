import { useEffect, useSyncExternalStore } from 'react';
import { client, ok } from '@apps/dashboard/src/api.js';
import { itemParam } from '../model.js';
import type { FilesRead } from './model.js';

// Which head of a PR Archivos shows (#955). While someone looks at it, a
// read that brings another head doesn't change the page: it waits behind
// «Recargar». Each head shown is the person's visit (POST /files/visit):
// what changed since their last one goes back to not viewed, and from
// where the commit selector offers «Desde tu última visita».

// The items whose Archivos is shown, the ones whose next read is still the
// opening's, and the read that brought another head.
const watching = new Set<string>();
const opening = new Set<string>();
const arrived = new Map<string, FilesRead>();
// The head each item showed last, and where the person's last visit was,
// before this page was opened: kept while it is.
const visited = new Map<string, string>();
// The items whose next head is the person's own: the changes they sent.
const expecting = new Set<string>();
const since = new Map<string, string>();
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
const tell = () => {
  for (const fn of listeners) fn();
};

// Archivos shown, or not. Shown with what was read a while ago, the read
// on opening shows what there is now (`stale`). Not shown, what arrived
// meanwhile is what it shows next.
export function watchHead(key: string, on: boolean, stale = false): FilesRead | null {
  if (on) {
    watching.add(key);
    if (stale) opening.add(key);
    return null;
  }

  watching.delete(key);
  opening.delete(key);

  return takeArrived(key);
}

// What a read of Archivos leaves shown: the same head as before, or the one
// read while nobody looks. Another one, while someone does, waits; true in
// `fresh` when it's the first time that head arrived.
export function keepShown(key: string, before: FilesRead | undefined, read: FilesRead): { shown: FilesRead; fresh: boolean } {
  const head = read.data.headSha;
  const first = opening.delete(key);
  const moved = !first && watching.has(key) && Boolean(before?.data.headSha) && Boolean(head) && head !== before!.data.headSha;
  const own = moved && expecting.delete(key);
  if (!moved || own) {
    if (arrived.delete(key)) tell();
    return { shown: read, fresh: false };
  }

  const fresh = arrived.get(key)?.data.headSha !== head;
  arrived.set(key, read);
  if (fresh) tell();

  return { shown: before!, fresh };
}

// The person sent the changes asked of ronin: the head that brings them
// shows as it arrives, without «Recargar». Another person's still waits.
export function expectOwnHead(key: string): void {
  expecting.add(key);
}

// The read that brought another head, taken to be shown (Recargar).
export function takeArrived(key: string): FilesRead | null {
  const read = arrived.get(key) ?? null;
  if (!read) return null;

  arrived.delete(key);
  tell();

  return read;
}

// The head that arrived while Archivos was shown, or null.
export function useArrived(key: string): string | null {
  return useSyncExternalStore(subscribe, () => arrived.get(key)?.data.headSha ?? null);
}

// The person sees `head`: their visit, once per head. `unviewed`, the files
// the server took back from viewed because they changed since.
export function useVisit(key: string, head: string | undefined, unviewed: (paths: string[]) => void): void {
  useEffect(() => {
    if (!head || visited.get(key) === head) return;

    visited.set(key, head);
    tell();
    void (
      ok(client.api.items[':id'].files.visit.$post({ param: itemParam(key), json: { headSha: head } })) as Promise<{ since: string | null; unviewed: string[] }>
    )
      .then((visit) => {
        if (visit.since && !since.has(key)) {
          since.set(key, visit.since);
          tell();
        }
        if (visit.unviewed.length) unviewed(visit.unviewed);
      })
      .catch(() => {});
  }, [key, head, unviewed]);
}

// The PR's commits since the person's last visit, up to the head shown, as
// the commit selector asks for them (<from>..<to>); null without any.
export function useSinceRange(key: string): string | null {
  return useSyncExternalStore(subscribe, () => {
    const from = since.get(key);
    const to = visited.get(key);

    return from && to && from !== to ? `${from}..${to}` : null;
  });
}

// For the tests: a page opened anew.
export function resetHeads(): void {
  watching.clear();
  opening.clear();
  arrived.clear();
  visited.clear();
  since.clear();
  expecting.clear();
  tell();
}
