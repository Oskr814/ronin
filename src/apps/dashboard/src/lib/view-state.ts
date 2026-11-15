import { useState } from 'react';

// A page's view (its filters, its sort, what's open) kept while the person
// is elsewhere: coming back finds it as it was.
const kept = new Map<string, unknown>();

// Kept for when the person comes back, without drawing the page again: what
// changes too often for that (the file in view while scrolling, #504).
export function keepView(key: string, value: unknown): void {
  kept.set(key, value);
}

// Every view forgotten: between tests.
export function forgetViews(): void {
  kept.clear();
}

export function useViewState<T>(key: string, initial: T): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => (kept.has(key) ? (kept.get(key) as T) : initial));
  return [
    value,
    (next: T) => {
      kept.set(key, next);
      setValue(next);
    },
  ];
}
