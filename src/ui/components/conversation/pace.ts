import { useEffect, useState } from 'react';

// What ronin says while it works, at a pace a person can read: it goes as
// fast as it goes, and what's seen changes when there was time to read it. Of
// what came meanwhile, the last one is next. Its answer doesn't wait.

const MIN_MS = 2_500;
const MAX_MS = 5_000;
const CHAR_MS = 45;
export const readMs = (text: string) => Math.min(MAX_MS, Math.max(MIN_MS, text.length * CHAR_MS));

// Longer than what it says between steps, or in several paragraphs: it's
// writing its answer, which is shown whole, as it comes.
const PHRASE_MAX = 240;
export const isAnswer = (text: string) => text.length > PHRASE_MAX || text.trim().includes('\n');

export interface Shown {
  text: string;
  // Since when.
  at: number;
}

// What's shown now that `text` came, and in how long to look again (null: not until something else comes).
export function paced(shown: Shown, text: string, now: number): { shown: Shown; wait: number | null } {
  if (!text || text === shown.text) return { shown, wait: null };
  // The same one, further on.
  if (shown.text && text.startsWith(shown.text)) return { shown: { ...shown, text }, wait: null };

  const left = shown.at + readMs(shown.text) - now;
  if (shown.text && left > 0 && !isAnswer(text)) return { shown, wait: left };

  return { shown: { text, at: now }, wait: null };
}

export function usePaced(text: string): Shown {
  const [shown, setShown] = useState<Shown>(() => ({ text, at: Date.now() }));
  const next = paced(shown, text, Date.now());
  // Said now, not one render later.
  if (next.shown !== shown) setShown(next.shown);

  useEffect(() => {
    const { wait } = paced(shown, text, Date.now());
    if (wait === null) return;

    const timer = setTimeout(() => setShown((was) => paced(was, text, Date.now()).shown), wait);

    return () => clearTimeout(timer);
  }, [shown, text]);

  return next.shown;
}
