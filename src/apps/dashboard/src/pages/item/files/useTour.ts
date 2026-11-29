import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { useViewState } from '@apps/dashboard/src/lib/view-state.js';
import { fileAnchor } from './diff.js';
import type { PrFiles } from './model.js';
import { saveTourMode, type TourMode } from './prefs.js';
import { lineKey, making, stopsOf, useAskPresentation, usePartActions, usePresentation, type Presentation, type Stop } from './presentation.js';

// The presentation (#479): whether it's being walked, where, and the files opened by hand meanwhile.
export function useTour(key: string, data: PrFiles | undefined, setCur: (path: string) => void, redraw: () => void, failed: (e: unknown) => boolean) {
  const shell = useShell();
  const [tour, setTour] = useViewState(`files:${key}:tour`, { on: false, at: 0 });
  const [tourOpen, setTourOpen] = useViewState<Record<string, boolean>>(`files:${key}:tour-open`, {});
  const [asking, setAsking] = useState(false);
  const pq = usePresentation(key, true);
  const askPresentation = useAskPresentation(key);
  const partActions = usePartActions(key, pq.data?.presentation?.headSha);
  // The stop whose questions are open, if any.
  const [qAt, setQAt] = useViewState<number | null>(`files:${key}:tour-q`, null);
  const balloonRef = useRef<HTMLDivElement>(null);
  const cardsRef = useRef<HTMLDivElement>(null);
  const tourAt = useRef<number | null>(null);
  const prow = pq.data?.presentation ?? null;
  const pres: Presentation | null = prow?.status === 'ready' ? prow.data : null;
  const presenting = Boolean(tour.on && pres);
  const stops: Stop[] = pres ? stopsOf(pres) : [];
  const at = Math.min(tour.at, Math.max(0, stops.length - 1));
  const stop = presenting ? stops[at] : null;
  const tourPath = stop && stop.file >= 0 ? pres!.files[stop.file].path : null;
  const stale = Boolean(prow && data && prow.headSha !== data.headSha);
  // A part's questions and "Me convence" (#479).
  const reviewed = new Set(pq.data?.reviewed ?? []);

  // The walk: each stop's file in view, the others folded unless opened by hand.
  const goStop = (i: number) => {
    setTour({ on: true, at: i });
    const st = stops[i];
    if (st && st.file >= 0) setCur(pres!.files[st.file].path);
  };
  const startTour = () => {
    setTourOpen({});
    tourAt.current = null;
    goStop(tour.on ? at : 0);
  };
  const stopTour = () => setTour({ on: false, at });
  const ask = async (again = false) => {
    setAsking(true);
    try {
      const got = await askPresentation(again);
      if (!making(got)) setAsking(false);
      if (again) setTour({ on: false, at: 0 });
    } catch (e) {
      setAsking(false);
      if (!failed(e)) shell.toast(`No se pudo pedir la presentación: ${(e as Error).message}`);
    }
  };
  const setTourMode = (m: TourMode) => {
    saveTourMode(m);
    redraw();
  };

  return {
    tour,
    tourOpen,
    setTourOpen,
    asking,
    setAsking,
    pq,
    partActions,
    qAt,
    setQAt,
    balloonRef,
    cardsRef,
    tourAt,
    prow,
    pres,
    presenting,
    stops,
    at,
    stop,
    tourPath,
    stale,
    reviewed,
    goStop,
    startTour,
    stopTour,
    ask,
    setTourMode,
  };
}

export type Tour = ReturnType<typeof useTour>;

// What the walk does on the page: the balloon next to the stop's lines, the
// lines brought into view, and a word when a presentation asked here is done.
export function useTourLayout(t: Tour, redraw: () => void) {
  const shell = useShell();
  const { presenting, stop, tourPath, pres, at, balloonRef, cardsRef, tourAt, qAt, tour, prow, asking, setAsking } = t;
  // The balloon next to the stop's lines (below them on a narrow diff), and
  // the lines brought into view when the stop changes.
  useLayoutEffect(() => {
    const cards = cardsRef.current;
    if (!presenting || !stop || !cards) {
      tourAt.current = null;
      return;
    }
    const card = tourPath ? document.getElementById(fileAnchor(tourPath)) : null;
    const part = stop.part >= 0 ? pres!.files[stop.file].parts[stop.part] : null;
    const row = (n: number) => card?.querySelector<HTMLElement>(`tr[data-k="${lineKey(Boolean(part?.old), n)}"]`) ?? null;
    const anchor = part ? row(part.from) : (card?.querySelector<HTMLElement>(':scope > header') ?? null);
    const b = balloonRef.current;
    const top = cards.getBoundingClientRect().top;
    if (b) {
      const below = cards.clientWidth < 860;
      b.classList.toggle('below', below);
      b.classList.toggle('free', !anchor);
      const end = part && below ? (row(part.to) ?? anchor) : anchor;
      b.style.top = `${anchor ? Math.max(8, (below ? end!.getBoundingClientRect().bottom + 22 : anchor.getBoundingClientRect().top - 14) - top) : 8}px`;
    }
    if (tourAt.current === at) return;
    tourAt.current = at;
    const target = anchor ?? cards;
    const scroller = document.getElementById('fdiffs');
    const smooth = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    if (scroller && scroller.scrollHeight > scroller.clientHeight)
      scroller.scrollTo({
        top: Math.max(0, target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - scroller.clientHeight * 0.22),
        behavior: smooth,
      });
    else target.scrollIntoView({ block: 'center', behavior: smooth });
  });
  // Its questions opened: the whole balloon in view.
  useEffect(() => {
    if (qAt !== null && qAt === tour.at)
      balloonRef.current?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }, [qAt]);
  useEffect(() => {
    if (!presenting) return;
    const again = () => redraw();
    addEventListener('resize', again);
    return () => removeEventListener('resize', again);
  }, [presenting]);
  // Asked here and done: said once, for the person to start it.
  const wasMaking = useRef(making(prow));
  useEffect(() => {
    const now = making(prow);
    if (wasMaking.current && !now && asking) {
      setAsking(false);
      shell.toast(prow?.status === 'ready' ? 'Lista la presentación: se abre con Presentar.' : `No se pudo presentar: ${prow?.error ?? 'la corrida falló'}`);
    }
    wasMaking.current = now;
  });
}
