import { useEffect, useRef, useState } from 'react';

// What's fixed at the page's foot, which the button goes above: a meeting's
// bar to approve, a conversation's box, the picker of a gateway's models.
const FOOT = '.reu-approve, .chat-composer, .gwm-foot';
const GAP = 12;

// The button that shows the hidden chat (#1237): it floats on the right,
// but out of the way. It hides while the page scrolls down and comes back
// when it scrolls up or reaches its end, and it goes above what's fixed at
// the foot. The page leaves it room at its end (app.css).
export function ChatOpen({ unread, where, onOpen }: { unread: boolean; where: string; onOpen: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [away, setAway] = useState(false);

  // Another page starts with it in sight.
  useEffect(() => setAway(false), [where]);

  useEffect(() => {
    const button = ref.current;
    if (!button) return;

    let frame = 0;
    const place = () => {
      frame = 0;
      button.style.bottom = '';
      const base = parseFloat(getComputedStyle(button).bottom) || 0;
      const { left, height } = button.getBoundingClientRect();
      let bottom = base;
      // Over what it would cover, from the lowest up: above one, it may cover the next.
      const feet = [...document.querySelectorAll(FOOT)].map((foot) => foot.getBoundingClientRect()).filter((r) => r.height > 0 && r.right > left);
      for (const r of feet.sort((a, b) => b.top - a.top)) {
        const covers = r.top < innerHeight - bottom && r.bottom > innerHeight - bottom - height;
        if (covers) bottom = innerHeight - r.top + GAP;
      }

      if (bottom !== base) button.style.bottom = `${bottom}px`;
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(place);
    };
    // Each scroller of the page (the document on a phone, the page's own
    // elsewhere), by where it was last (a page starts at its top); the
    // sidebar's doesn't count.
    const last = new WeakMap<Element, number>();
    const onScroll = (event: Event) => {
      const scroller = event.target === document ? document.scrollingElement : event.target;
      if (!(scroller instanceof Element) || (scroller !== document.scrollingElement && !scroller.closest('#center'))) return;

      const y = scroller.scrollTop;
      const before = last.get(scroller) ?? 0;
      last.set(scroller, y);
      const end = y + scroller.clientHeight >= scroller.scrollHeight - 4;
      if (end || y < before - 2) setAway(false);
      else if (y > before + 2) setAway(true);

      schedule();
    };
    const changes = new MutationObserver(schedule);
    changes.observe(document.getElementById('center') ?? document.body, { childList: true, subtree: true });
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    addEventListener('resize', schedule);
    schedule();

    return () => {
      cancelAnimationFrame(frame);
      changes.disconnect();
      document.removeEventListener('scroll', onScroll, { capture: true });
      removeEventListener('resize', schedule);
    };
  }, []);

  return (
    <button ref={ref} type="button" className={`chat-open${away ? ' away' : ''}`} title="Mostrar el chat (.)" aria-label="Mostrar el chat" onClick={onOpen}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 5h16v11H9l-5 4z" />
      </svg>
      {unread && <i className="unr" title="Hay mensajes sin leer" />}
    </button>
  );
}
