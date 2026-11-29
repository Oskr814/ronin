import { useEffect, useRef, useState, type RefObject } from 'react';
import type { PrFile } from './diff.js';

// Whether a card's diff is drawn (#504): once it comes near the view, and
// from then on, so what was read stays as it was. A PR with hundreds of
// files drew every line at once: 17.400 rows, and the page stuck for
// seconds. The view is the list of diffs when it scrolls on its own, or
// the page (a phone); without an IntersectionObserver (the tests), all at once.
export function useNear(eager: boolean): [RefObject<HTMLElement | null>, boolean] {
  const ref = useRef<HTMLElement>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const el = ref.current;
    if (near || eager || !el) return;
    const list = el.closest<HTMLElement>('#fdiffs');
    const root = list && getComputedStyle(list).overflowY !== 'visible' ? list : null;
    const io = new IntersectionObserver(
      (seen) => {
        if (seen.some((e) => e.isIntersecting)) setNear(true);
      },
      { root, rootMargin: `${NEAR_PX}px 0px` },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [near, eager]);
  // Drawn once, it stays: going to it and back doesn't hide it again.
  useEffect(() => {
    if (eager && !near) setNear(true);
  }, [eager, near]);
  return [ref, near || eager];
}

// How far ahead of the view a card is drawn: a few screens.
const NEAR_PX = 1500;
// table.fdiff's line: 12px at 1.55; a card's header.
const ROW_PX = 18.6;
export const HEADER_PX = 34;

// The size a card out of view stands for (content-visibility, app.css),
// until the browser lays it out once and keeps the real one.
export const sized = (px: number) => ({ containIntrinsicSize: `auto ${px}px` });

export function estimatedHeight(file: PrFile): number {
  return Math.round((file.patch ? file.patch.split('\n').length : 1) * ROW_PX);
}
