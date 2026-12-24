import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { isMobile } from '@apps/dashboard/src/lib/format.js';
import { HEADER_PX } from './useNear.js';

// Keeps what someone reads where it is while the files change under them
// (#1345): the line at the top of the view is told by its text, as its
// number moves when lines come before it. The browser's own anchoring
// can't: a line that changes is another element, and Safari has none.

interface Place {
  path: string;
  // The line's text, and which of the ones with that text it is.
  text: string | null;
  nth: number;
  // Where the line was, and its card.
  y: number;
  cardY: number;
}

// On a phone the page scrolls, under its Volver; elsewhere, the list of diffs, under its toolbar.
const PHONE_TOP = 48;

const scrollerOf = () => (isMobile() ? null : document.getElementById('fdiffs'));
const topOf = () => (isMobile() ? PHONE_TOP : (document.querySelector('#fdiffs .ftool')?.getBoundingClientRect().bottom ?? 0));
const cards = () => [...document.querySelectorAll<HTMLElement>('#fdiffs .fcard')];
const linesOf = (card: HTMLElement) => [...card.querySelectorAll<HTMLElement>('table.fdiff tr')];

function placeNow(): (Place & { moved: boolean }) | null {
  const scroller = scrollerOf();
  const top = topOf() + (scroller ? HEADER_PX : 0);
  const card = cards().find((c) => c.getBoundingClientRect().bottom > top);
  if (!card) return null;

  const lines = linesOf(card);
  const i = lines.findIndex((l) => l.getBoundingClientRect().top >= top);
  const text = i >= 0 ? lines[i].textContent && textOf(lines[i]) : null;
  const cardY = card.getBoundingClientRect().top;

  return {
    path: card.dataset.file ?? '',
    text,
    nth: text === null ? 0 : lines.slice(0, i).filter((l) => textOf(l) === text).length,
    y: i >= 0 ? lines[i].getBoundingClientRect().top : cardY,
    cardY,
    moved: (scroller ? scroller.scrollTop : window.scrollY) > 0,
  };
}

// A line's code, without its numbers.
const textOf = (line: HTMLElement) => line.querySelector('td.c')?.textContent ?? line.textContent ?? '';

function backTo(place: Place): void {
  const card = cards().find((c) => c.dataset.file === place.path);
  if (!card) return;

  const same = place.text === null ? [] : linesOf(card).filter((l) => textOf(l) === place.text);
  const line = same[Math.min(place.nth, same.length - 1)];
  const { top, bottom } = card.getBoundingClientRect();
  let by = line ? line.getBoundingClientRect().top - place.y : top - place.cardY;
  // Shorter now than what was above the view: it stays at its top.
  if (!line && bottom - by <= topOf() + HEADER_PX) by = top - topOf();
  if (Math.abs(by) < 1) return;

  const scroller = scrollerOf();
  if (scroller) scroller.scrollTop += by;
  else window.scrollBy(0, by);
}

// The files on the screen, as one text: the same while they are.
const inView = () =>
  cards()
    .filter((c) => {
      const { top, bottom } = c.getBoundingClientRect();
      return bottom > PHONE_TOP && top < innerHeight;
    })
    .map((c) => c.dataset.file)
    .join('\n');

type PlaceRef = RefObject<ReturnType<typeof placeNow>>;

// Where the person is, and the files on the screen, a line each.
export function useReading(): { place: PlaceRef; paths: string } {
  const place: PlaceRef = useRef(null);
  const [paths, setPaths] = useState('');

  useEffect(() => {
    let frame = 0;
    const read = () => {
      frame = 0;
      place.current = placeNow();
      setPaths(inView());
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    read();
    addEventListener('scroll', onScroll, { capture: true, passive: true });

    return () => {
      cancelAnimationFrame(frame);
      removeEventListener('scroll', onScroll, true);
    };
  }, []);

  return { place, paths };
}

// Back there each time what's drawn (`version`) changes, before it's seen.
export function useStay(place: PlaceRef, version: string): void {
  useLayoutEffect(() => {
    // At the top there's nothing to keep: what comes is seen as it comes.
    if (place.current?.moved) backTo(place.current);
    place.current = placeNow();
  }, [place, version]);
}
