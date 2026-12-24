import { useEffect, useLayoutEffect, useRef } from 'react';
import { amountText, isQuiet, type Going } from './text.js';

// An install's bar and its amount (#1381). What came is read every half
// second or so, in uneven pieces: the bar goes after it frame by frame, at a
// speed that changes smoothly, instead of jumping to each. It's drawn on the
// elements themselves, so nothing is made again while it moves.

// How hard it goes after what came: a critically damped spring.
const PULL = 3.5;

export interface Motion {
  shown: number;
  speed: number;
  from: number;
  to: number;
  // When the last piece was known, and how long until the next, about.
  at: number;
  every: number;
}

export const still = (got: number, now: number): Motion => ({ shown: got, speed: 0, from: got, to: got, at: now, every: 500 });

export function heard(m: Motion, got: number, now: number): Motion {
  return { ...m, from: Math.min(m.to, got), to: got, at: now, every: Math.min(2_500, Math.max(300, now - m.at)) };
}

export function moved(m: Motion, now: number, dt: number): Motion {
  const goal = m.from + (m.to - m.from) * Math.min(1, Math.max(0, now - m.at) / m.every);
  const speed = m.speed + (PULL * PULL * (goal - m.shown) - 2 * PULL * m.speed) * dt;

  return { ...m, speed, shown: Math.max(0, m.shown + speed * dt) };
}

export function useProgress(p: Going, short = false) {
  const bar = useRef<HTMLDivElement>(null);
  const amount = useRef<HTMLSpanElement>(null);
  const motion = useRef<Motion | null>(null);
  const latest = useRef(p);
  const got = p.step === 'checking' ? p.bytes : p.got;

  const draw = useRef(() => {
    const now = latest.current;
    const part = Math.min(1, (motion.current?.shown ?? 0) / now.bytes);
    const text = amountText(now, Math.min(now.bytes, motion.current?.shown ?? 0), short);
    if (amount.current && amount.current.textContent !== text) amount.current.textContent = text;
    if (!bar.current) return;

    bar.current.setAttribute('aria-valuenow', String(Math.round(part * 100)));
    bar.current.classList.toggle('still', isQuiet(now) || now.step === 'checking');
    (bar.current.firstElementChild as HTMLElement).style.transform = `scaleX(${part})`;
  });

  // Whoever comes back to the page finds it where it goes, not from zero.
  useLayoutEffect(() => {
    latest.current = p;
    const now = performance.now();
    if (!motion.current || got < motion.current.to) motion.current = still(got, now);
    else if (got > motion.current.to) motion.current = heard(motion.current, got, now);
    draw.current();
  }, [p, got]);

  useEffect(() => {
    let last = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const dt = Math.min(0.05, Math.max(0, now - last) / 1000);
      last = now;
      if (motion.current) motion.current = moved(motion.current, now, dt);
      draw.current();
      frame = requestAnimationFrame(step);
    });

    return () => cancelAnimationFrame(frame);
  }, []);

  return {
    bar: (
      <div ref={bar} className="in-bar" role="progressbar" aria-label="Descarga" aria-valuemin={0} aria-valuemax={100}>
        <i />
      </div>
    ),
    amount: <span ref={amount} className="in-mb" />,
  };
}
