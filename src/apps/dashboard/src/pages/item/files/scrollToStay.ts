// Scrolls to an element of Archivos and keeps it there (#1077). The cards out
// of view stand for an estimated height (content-visibility, app.css), and one
// near the view draws its lines a moment later (useNear): as they take their
// real height, what was scrolled to moves away. So it goes back to it, frame
// by frame, until nothing moves, or the person scrolls or presses something.

// This long without moving, it's there; this long in all, it's enough.
const QUIET_FRAMES = 12;
const MAX_FRAMES = 90;
const TAKES_OVER = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const;

let stop: () => void = () => {};

export function scrollToStay(el: HTMLElement, block: 'start' | 'center' = 'start'): void {
  stop();
  const scroller = el.closest<HTMLElement>('#fdiffs');
  const place = () => `${Math.round(el.getBoundingClientRect().top)}/${scroller?.scrollHeight ?? 0}`;
  const go = () => {
    el.scrollIntoView({ block });
    return place();
  };
  let at = go();
  let quiet = 0;
  let frames = 0;
  let frame = 0;

  const end = () => {
    cancelAnimationFrame(frame);
    for (const type of TAKES_OVER) removeEventListener(type, end, true);
  };
  const check = () => {
    frames += 1;
    if (!el.isConnected || frames > MAX_FRAMES || quiet >= QUIET_FRAMES) return end();

    if (place() === at) quiet += 1;
    else {
      quiet = 0;
      at = go();
    }
    frame = requestAnimationFrame(check);
  };

  for (const type of TAKES_OVER) addEventListener(type, end, { capture: true, passive: true });
  frame = requestAnimationFrame(check);
  stop = end;
}
