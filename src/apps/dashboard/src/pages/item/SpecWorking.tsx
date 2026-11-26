import { useEffect, useRef, useState } from 'react';

// What ronin is doing while it answers a spec's message (#772), the way an
// agent's terminal shows it: the step going on as an action in progress
// («Leyendo …»), the last few done under it, and the time it's been at it.
// Before the first step and between steps (it thinks, it writes), a phrase that changes every few
// seconds, so it never looks stuck.

const SHOWN_DONE = 3;
// A step older than this is no longer what it's doing: it's thinking.
const STEP_FRESH_MS = 8_000;
const PHRASE_MS = 3_500;
const PHRASES = ['Pensando', 'Revisando el spec', 'Ordenando las ideas', 'Buscando el mejor enfoque', 'Escribiendo la respuesta'];

// «Leyó x» → «Leyendo x»: the step going on.
const GOING: Array<[RegExp, string]> = [
  [/^Leyó /, 'Leyendo '],
  [/^Editó /, 'Editando '],
  [/^Escribió /, 'Escribiendo '],
  [/^Buscó /, 'Buscando '],
];
export function going(step: string): string {
  for (const [past, now] of GOING) if (past.test(step)) return step.replace(past, now);

  return step;
}

export function phraseAt(ms: number): string {
  return PHRASES[Math.floor(ms / PHRASE_MS) % PHRASES.length]!;
}

export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));

  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
}

export function SpecWorking({ steps, since }: { steps: string[]; since: string }) {
  const [now, setNow] = useState(Date.now());
  const changed = useRef({ count: steps.length, at: Date.now() });
  if (changed.current.count !== steps.length) changed.current = { count: steps.length, at: Date.now() };
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const last = steps.at(-1);
  const fresh = last !== undefined && now - changed.current.at < STEP_FRESH_MS;
  const doing = fresh ? going(last) : phraseAt(now);
  const done = (fresh ? steps.slice(0, -1) : steps).slice(-SHOWN_DONE);

  return (
    <div className="spec-working" aria-live="polite">
      {done.length > 0 && (
        <ul className="sw-done">
          {done.map((s, i) => (
            <li key={`${steps.length}-${i}`} title={s}>
              {s}
            </li>
          ))}
        </ul>
      )}
      <span className="typing">
        <span className="dot live" />
        <span key={doing} className="sw-now" title={`${doing}…`}>
          {doing}…
        </span>
        <span className="sw-time">{elapsed(now - Date.parse(since))}</span>
      </span>
    </div>
  );
}
