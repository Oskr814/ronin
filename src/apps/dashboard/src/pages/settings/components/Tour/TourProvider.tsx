import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { nextStep, setTour, stepPlace, stepsOf, useTourOn, type Setup, type StepKey } from '@apps/dashboard/src/lib/first-steps.js';
import { shellLayer, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { TourContext, type Tour } from './context.js';

// The tour of Ajustes (#1438), and the bar that takes its place: above the
// page while something is missing and no balloon says it, because the tour
// was left or because this page has nothing of it.

const BAR: Record<StepKey, string> = {
  workspace: 'Crea el workspace: un nombre alcanza.',
  code: 'Conecta dónde están tus repositorios y agrega el primero.',
  issues: 'Elige de dónde salen los issues.',
  agent: 'Conecta el agente que hace los cambios.',
};

// A field with something written keeps its Esc.
const writing = (el: Element | null) => (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.value !== '';

// `setup`: the workspace being set up, null for one that already works.
// `of`: the steps this page is for, done here in whatever order.
export function TourProvider({ setup, of, children }: { setup: Setup | null; of: readonly StepKey[]; children: ReactNode }) {
  const shell = useShell();
  const on = useTourOn();
  const [placed, setPlaced] = useState(0);
  const place = useCallback(() => {
    setPlaced((n) => n + 1);

    return () => setPlaced((n) => n - 1);
  }, []);

  const steps = useMemo(() => (setup ? stepsOf(setup) : []), [setup]);
  const pending = nextStep(steps);
  const step = steps.find((s) => of.includes(s.key) && !s.done) ?? pending;
  const showing = on && placed > 0;

  const go = useCallback(() => {
    if (setup && pending) shell.openSettings('workspaces', stepPlace(pending.key, setup));
  }, [setup, pending, shell]);
  const close = useCallback(() => {
    setTour(false);
    shell.openToday();
  }, [shell]);

  useEffect(() => {
    if (!showing) return;

    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || shellLayer() || writing(document.activeElement)) return;
      close();
    };
    document.addEventListener('keydown', onKey);

    return () => document.removeEventListener('keydown', onKey);
  }, [showing, close]);

  const tour = useMemo<Tour>(
    () => ({ on, steps, step: step?.key ?? null, ready: Boolean(setup) && !pending, setup, place, next: go, close }),
    [on, steps, step, setup, pending, place, go, close],
  );
  const resume = () => {
    setTour(true);
    if (!placed) go();
  };

  return (
    <TourContext.Provider value={tour}>
      {step && !showing ? (
        <div className="int-notice guide" role="status" data-guide>
          <span>
            <span className="conn-step">
              Primeros pasos · {steps.indexOf(step) + 1} de {steps.length}
            </span>
            {BAR[step.key]}
          </span>
          <button className="btn-s primary" onClick={on ? go : resume}>
            {on ? step.title : 'Seguir con el tour'}
          </button>
        </div>
      ) : null}
      {children}
    </TourContext.Provider>
  );
}
