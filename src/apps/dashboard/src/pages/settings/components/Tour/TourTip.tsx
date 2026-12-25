import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import type { StepKey } from '@apps/dashboard/src/lib/first-steps.js';
import { useTour } from './context.js';

// A balloon of the tour (#1438): goes in the page right before what it
// points at, in its own space, so it never covers anything; the styles
// outline what comes next to it. There's no «Siguiente»: doing the thing
// changes the workspace, and with it the step.

// The last one scrolled to: a page drawn again isn't moved.
let scrolledTo = '';

// Closing the workspace and the code says which section comes; the others
// are said by the next balloon.
const ANNOUNCES: Partial<Record<StepKey, StepKey>> = { workspace: 'code', code: 'issues' };

export function TourTip({
  step,
  title,
  children,
  act,
  closes = false,
  under = false,
}: {
  // The step it's of; 'ready', once they're all done.
  step: StepKey | 'ready';
  title: string;
  children: ReactNode;
  act?: { text: string; run: () => void; primary?: boolean };
  // Whether doing what it says ends the step.
  closes?: boolean;
  // Points at what's above it.
  under?: boolean;
}) {
  const tour = useTour();
  const box = useRef<HTMLDivElement>(null);
  const here = step === 'ready' ? tour.ready : tour.step === step;
  const shown = here && tour.on;
  const { place } = tour;

  useLayoutEffect(() => (here ? place() : undefined), [here, place]);
  useEffect(() => {
    const id = `${tour.setup?.workspace?.slug ?? ''}:${title}`;
    if (!shown || scrolledTo === id) return;

    scrolledTo = id;
    box.current?.scrollIntoView?.({ block: 'center' });
  }, [shown, title, tour.setup]);

  if (!shown) return null;

  const at = tour.steps.findIndex((s) => s.key === step);
  const after = closes && step !== 'ready' ? tour.steps.find((s) => s.key === ANNOUNCES[step] && !s.done) : undefined;

  return (
    <div className={under ? 'tour under' : 'tour'} role="note" aria-label="Primeros pasos" data-tour={step} ref={box}>
      <span className="conn-step">{step === 'ready' ? 'Listo' : `${at + 1} de ${tour.steps.length}`}</span>
      <b>{title}</b>
      <p>{children}</p>
      <div className="acts">
        {act ? (
          <button type="button" className={act.primary ? 'btn-s primary' : 'btn-s'} data-touract onClick={act.run}>
            {act.text}
          </button>
        ) : null}
        {step === 'ready' ? null : (
          <button type="button" className="btn-s" data-tourclose onClick={tour.close}>
            Seguir después
          </button>
        )}
        {after ? (
          <span className="next">
            <span>Después:</span> {after.title}
          </span>
        ) : null}
      </div>
    </div>
  );
}
