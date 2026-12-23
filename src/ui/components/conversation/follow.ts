import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';

// Where a conversation's messages are while it grows: the dashboard's column
// scrolls by itself (#1078), and so does the live preview's chat.

// The earlier messages come in above: what was being read stays where it
// was (#1121). `keep` before asking for them; `first`, the first one shown,
// changes when they came.
export function useKeepPlace(scroller: RefObject<HTMLElement | null>, first: unknown): () => void {
  const below = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (below.current === null || !el) return;

    el.scrollTop = el.scrollHeight - below.current;
    below.current = null;
  }, [first, scroller]);

  return useCallback(() => {
    const el = scroller.current;
    below.current = el ? el.scrollHeight - el.scrollTop : null;
  }, [scroller]);
}

// What stays fixed at the conversation's foot: whatever follows its
// messages, all of it (#1028). Over the box go the changes not sent yet and
// what ronin is waiting for, so the box's own top is not where the view
// ends: measured from there, the last message ended under the bar.
const footOf = (chat: HTMLElement): Element | null => chat.nextElementSibling ?? chat.parentElement?.querySelector('.chat-composer') ?? null;

// How far the conversation's last message goes past what's in view, above what's fixed at the foot.
export function pastEnd(scroller: HTMLElement, chat: HTMLElement): number {
  const foot = footOf(chat);
  const last = chat.lastElementChild;
  if (!last) return 0;

  const limit = Math.min(foot?.getBoundingClientRect().top ?? Infinity, scroller.getBoundingClientRect().bottom);

  return last.getBoundingClientRect().bottom - limit;
}

// Close enough to the end to count as there.
export const atEnd = (scroller: HTMLElement, chat: HTMLElement) => pastEnd(scroller, chat) <= 48;

// How far the start of ronin's answer, the last thing in the conversation, is from the top of the view.
function toStart(scroller: HTMLElement, chat: HTMLElement): number {
  const last = chat.lastElementChild;

  return last?.matches('.msg.ai') ? last.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 20 : Infinity;
}

// The last message the person wrote, by its element.
const lastWritten = (chat: HTMLElement) => [...chat.querySelectorAll('.msg.mine')].at(-1);

// Keeps the end of the conversation in view while it grows, if it was: one
// who scrolled up to read stays where they are. The foot growing (the bar
// of changes not sent yet coming in when ronin leaves a commit, the box
// taking more lines) covers the end too, so it's watched as well.
// ronin's answer never goes past its start: a long one is read from there.
// Opening how it did one that ended moves nothing; writing goes to the end.
export function followEnd(scroller: HTMLElement | null, chat: HTMLElement | null): (() => void) | undefined {
  if (!scroller || !chat || typeof ResizeObserver === 'undefined') return;

  let pinned = atEnd(scroller, chat);
  const onScroll = () => {
    pinned = atEnd(scroller, chat);
  };
  const onClick = (e: MouseEvent) => {
    if ((e.target as Element).closest('.cv-how:not(.on) > summary')) pinned = false;
  };
  let wrote = lastWritten(chat);
  const grew = new ResizeObserver(() => {
    const now = lastWritten(chat);
    if (now !== wrote) pinned = true;
    wrote = now;

    const by = Math.min(pastEnd(scroller, chat), toStart(scroller, chat));
    if (pinned && by > 0) scroller.scrollTop += by + 8;
  });
  const foot = footOf(chat);

  scroller.addEventListener('scroll', onScroll, { passive: true });
  chat.addEventListener('click', onClick);
  grew.observe(chat);
  grew.observe(scroller);
  if (foot) grew.observe(foot);

  return () => {
    scroller.removeEventListener('scroll', onScroll);
    chat.removeEventListener('click', onClick);
    grew.disconnect();
  };
}
