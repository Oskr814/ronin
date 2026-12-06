import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Detail } from '@apps/portal/src/api.js';
import { TEAM_NAME } from '@apps/portal/src/lib/text.js';

export function useThreadScroll(d: Detail | undefined, n: number, skipping: boolean) {
  // The thread stays at the bottom while the person is there; a new round of
  // questions opens at ronin's message instead.
  const thread = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const shownRound = useRef<string | null>(null);
  const round = d?.status === 'interviewing' && !skipping ? `${n}:${d.interview.round}` : null;
  useLayoutEffect(() => {
    const el = thread.current;
    if (!el || !d) return;
    if (round && shownRound.current !== round) {
      shownRound.current = round;
      const msgs = el.querySelectorAll<HTMLElement>('.msg');
      const last = msgs[msgs.length - 1];
      if (last) el.scrollTop = last.offsetTop - el.offsetTop - 16;
    } else if (!round && atBottom.current) el.scrollTop = el.scrollHeight;
  });
  const imageLoaded = () => {
    if (!round && atBottom.current && thread.current) thread.current.scrollTop = thread.current.scrollHeight;
  };
  // A message that arrives while the person reads further up: a notice that
  // takes them down, instead of moving what they read (#372). ronin's, said
  // to a screen reader too.
  const count = d?.messages.length ?? 0;
  const counted = useRef(count);
  const [below, setBelow] = useState(false);
  const [said, setSaid] = useState('');
  useEffect(() => {
    const before = counted.current;
    counted.current = count;
    if (!d || !before || count <= before) return;
    if (!atBottom.current) setBelow(true);
    const last = d.messages.at(-1);
    if (last?.from === 'ronin') setSaid(`ronin te escribió: ${last.text ?? 'una respuesta nueva'}`);
    if (last?.from === 'team') setSaid(`El ${TEAM_NAME.toLowerCase()} te escribió: ${last.text ?? 'un mensaje nuevo'}`);
  }, [count, d]);
  const toBottom = () => {
    const el = thread.current;
    setBelow(false);
    el?.scrollTo({ top: el.scrollHeight, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  };

  return { thread, atBottom, imageLoaded, below, setBelow, said, toBottom };
}
