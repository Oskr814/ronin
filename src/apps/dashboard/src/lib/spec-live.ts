import { useSyncExternalStore } from 'react';

// The text of ronin's answer as it's written (#931): the bus brings it in
// pieces (`spec-text`, from where each one goes), and the answer shows it
// until it's done and read with the rest. The chat's answers too
// (lib/chat/events.ts, `chat-text`), under a key of their own.
const liveTexts = new Map<string, string>();
const listeners = new Set<() => void>();
const liveKey = (session: string, n: number) => `${session}:${n}`;

export function liveTextArrived(e: { session: string; n: number; from: number; add: string }): void {
  const key = liveKey(e.session, e.n);
  const now = liveTexts.get(key) ?? '';
  // A piece past what's here missed one before it: the saved text catches up.
  if (e.from > now.length) return;
  liveTexts.set(key, now.slice(0, e.from) + e.add);
  for (const l of listeners) l();
}

// What's shown of an answer under way: what came by the bus, or what was saved, the longer.
export function useLiveText(session: string, n: number, saved: string): string {
  const live = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => liveTexts.get(liveKey(session, n)) ?? '',
  );
  if (saved.length > live.length) liveTexts.set(liveKey(session, n), saved);

  return saved.length > live.length ? saved : live;
}
