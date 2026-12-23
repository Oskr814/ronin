import { useSyncExternalStore } from 'react';

// The text of ronin's answer as it's written (#931): the bus brings it in
// pieces (`spec-text`, from where each one goes), and the answer shows it
// until it's done and read with the rest. The chat's answers too
// (lib/chat/events.ts, `chat-text`), under a key of their own.
// Between steps it says something else: that text starts over (from 0).
interface Live {
  text: string;
  // What it said before: a saved text that's one of these is behind.
  passed: string[];
}
const NONE: Live = { text: '', passed: [] };
const liveTexts = new Map<string, Live>();
const listeners = new Set<() => void>();
const liveKey = (session: string, n: number) => `${session}:${n}`;

export function liveTextArrived(e: { session: string; n: number; from: number; add: string }): void {
  const key = liveKey(e.session, e.n);
  const now = liveTexts.get(key) ?? NONE;
  // A piece past what's here missed one before it: the saved text catches up.
  if (e.from > now.text.length) return;

  const passed = e.from === 0 && now.text ? [...now.passed, now.text] : now.passed;
  liveTexts.set(key, { text: now.text.slice(0, e.from) + e.add, passed });
  for (const l of listeners) l();
}

// Whether what was saved is further on than what came by the bus: more of the
// same, or something said after it that never came.
const ahead = (saved: string, { text, passed }: Live) =>
  saved !== '' && !text.startsWith(saved) && (saved.startsWith(text) || !passed.some((p) => p.startsWith(saved)));

// What's shown of an answer under way: what came by the bus, or what was saved, the last of them.
export function useLiveText(session: string, n: number, saved: string): string {
  const key = liveKey(session, n);
  const live = useSyncExternalStore(
    (l) => {
      listeners.add(l);

      return () => listeners.delete(l);
    },
    () => liveTexts.get(key) ?? NONE,
  );
  if (!ahead(saved, live)) return live.text;

  // What comes next by the bus goes on from it.
  const more = saved.startsWith(live.text);
  liveTexts.set(key, { text: saved, passed: more ? live.passed : [...live.passed, live.text] });

  return saved;
}
