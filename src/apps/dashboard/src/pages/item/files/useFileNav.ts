import { useEffect, useLayoutEffect, useRef } from 'react';
import { isMobile } from '@apps/dashboard/src/lib/format.js';
import { landOn } from '@apps/dashboard/src/lib/motion.js';
import { keepView } from '@apps/dashboard/src/lib/view-state.js';
import { fileAnchor, type PrFile } from './diff.js';
import { takeJump, type PrFiles } from './model.js';
import { scrollToStay } from './scrollToStay.js';
import { toolbarHeight } from './toolbarHeight.js';

// How far the list scrolls from a file chosen before the one at the top is marked.
const LEAVES_PX = 120;

interface Args {
  key: string;
  data: PrFiles | undefined;
  files: PrFile[];
  cur: string | null;
  setCur(path: string): void;
  setTree(on: boolean): void;
  fold: Record<string, boolean>;
  setFold(f: Record<string, boolean>): void;
  viewed: Set<string>;
  isFolded(file: PrFile): boolean;
  redraw(): void;
}

// Going through the files: to one (the tree, j/k, a comment), and the file
// in view as the list scrolls, marked in the tree.
export function useFileNav({ key, data, files, cur, setCur, setTree, fold, setFold, viewed, isFolded, redraw }: Args) {
  const scrollTo = useRef<{ path: string; comment?: string; thread?: string } | null>(null);
  // The file in view as the list scrolls (#504): marked in the tree on the
  // page itself, not by drawing everything again on every file that goes by.
  const inView = useRef<string | null>(null);
  // The one the person chose (#1165): in the tree, with a click or a
  // selection. It stays marked though another is at the top, as the list
  // settles or the page moves it, until they scroll away from it or it's out of view. `top`:
  // where it was on screen when they began to; null while they haven't.
  const chosen = useRef<{ path: string; top: number | null } | null>(null);
  const scrollFrame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(scrollFrame.current), []);
  const markInView = (path: string | null) => {
    for (const row of document.querySelectorAll<HTMLElement>('#ftrows .ffile')) row.setAttribute('aria-current', String(row.dataset.path === path));
  };
  // `thread`: a thread of the file to land on (#960), or a line (#1344), opened even if the file was viewed.
  const go = (path: string, comment?: string, thread?: string) => {
    inView.current = path;
    chosen.current = { path, top: null };
    setCur(path);
    // On a phone the tree covers the diffs: choosing a file closes it.
    if (isMobile()) setTree(false);
    const file = data?.files.find((f) => f.path === path);
    if (file && isFolded(file) && (thread || !viewed.has(path))) setFold({ ...fold, [path]: false });
    scrollTo.current = { path, comment, thread };
    redraw();
  };
  const jump = data && takeJump(key);
  // A line the diff doesn't show leaves it at its file.
  if (jump) go(jump.path, jump.comment, jump.line ? `tr[data-line="${jump.line}"]` : undefined);
  useLayoutEffect(() => {
    const to = scrollTo.current;
    if (!to) return;
    scrollTo.current = null;
    const file = document.getElementById(fileAnchor(to.path));
    const comment = to.comment ? document.getElementById(`p-${to.comment}`) : to.thread ? (file?.querySelector<HTMLElement>(to.thread) ?? null) : null;
    if (comment) scrollToStay(comment, 'center');
    else if (file) scrollToStay(file);
    landOn(comment ?? file);
  });

  // A file marked viewed folds where it is, as in GitHub: its header stays
  // where it was on screen, or at the top if the list had scrolled past it
  // (under the sticky toolbar: where going to a file leaves it, its scroll-margin).
  // Without this the scroll stays put and everything below jumps up by the
  // lines the file had.
  const holding = useRef<{ path: string; top: number } | null>(null);
  const foldInPlace = (path: string) => {
    const card = document.getElementById(fileAnchor(path));
    const diffs = document.getElementById('fdiffs');
    if (!card || !diffs) return;

    const floor = diffs.getBoundingClientRect().top + (parseFloat(getComputedStyle(card).scrollMarginTop) || 0);
    holding.current = { path, top: Math.max(card.getBoundingClientRect().top, floor) };
  };
  useLayoutEffect(() => {
    const hold = holding.current;
    const card = hold && document.getElementById(fileAnchor(hold.path));
    const diffs = document.getElementById('fdiffs');
    if (!hold || !card?.classList.contains('folded') || !diffs) return;

    holding.current = null;
    diffs.scrollTop += card.getBoundingClientRect().top - hold.top;
    // The file in view is now the one under it, even if nothing scrolled: `v` goes on from there.
    const next = (card.nextElementSibling as HTMLElement | null)?.dataset.file;
    if (!next) return;

    inView.current = next;
    keepView(`files:${key}:cur`, next);
    markInView(next);
  });

  const drawnAt = cur ?? files[0]?.path;
  // Where it is now: scrolled to, or gone to.
  const shown = inView.current ?? drawnAt;
  // The same, when a key is pressed: the list may have scrolled since this was drawn.
  const now = () => inView.current ?? drawnAt;

  // The file in view is the one marked in the tree: read once a frame, as
  // scrolling sends many events in one.
  const onScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const diffs = e.currentTarget;
    if (scrollFrame.current) return;
    scrollFrame.current = requestAnimationFrame(() => {
      scrollFrame.current = 0;
      followView(diffs);
    });
  };
  // The file being read: marked in the tree, and kept for the way back.
  const takeView = (at: string) => {
    inView.current = at;
    keepView(`files:${key}:cur`, at);
    markInView(at);
  };
  // A click or a selection in a file's card makes it the file in view, even
  // if the list didn't scroll it to the top: it's the one being read.
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const at = (e.target as HTMLElement).closest<HTMLElement>('.fcard')?.dataset.file;
    // Not a file: its scrollbar, or what goes over the list.
    if (!at) {
      chosen.current = null;
      return;
    }

    chosen.current = { path: at, top: null };
    if (at !== inView.current) takeView(at);
  };
  // The person scrolls the list: from here on, how far the chosen one goes counts.
  const onWheel = () => {
    const card = chosen.current?.top === null ? document.getElementById(fileAnchor(chosen.current.path)) : null;
    if (card) chosen.current!.top = card.getBoundingClientRect().top;
  };
  const staysChosen = (diffs: HTMLElement): boolean => {
    const card = chosen.current && document.getElementById(fileAnchor(chosen.current.path));
    if (!card) return false;

    const { top, bottom } = card.getBoundingClientRect();
    const view = diffs.getBoundingClientRect();
    const seen = bottom > view.top + toolbarHeight(diffs) && top < view.bottom;
    const from = chosen.current!.top;

    return seen && (from === null || Math.abs(top - from) < LEAVES_PX);
  };
  const followView = (diffs: HTMLElement) => {
    if (staysChosen(diffs)) return;

    chosen.current = null;
    // Right under the toolbar, with a pixel for the rounding of the scroll.
    const top = diffs.getBoundingClientRect().top + toolbarHeight(diffs) + 1;
    let at: string | null = null;
    for (const card of diffs.querySelectorAll<HTMLElement>('.fcard')) if (card.getBoundingClientRect().top <= top) at = card.dataset.file ?? null;
    if (!at || at === inView.current) return;

    takeView(at);
  };

  return { go, foldInPlace, markInView, shown, now, onScroll, onPointerDown, onWheel };
}
