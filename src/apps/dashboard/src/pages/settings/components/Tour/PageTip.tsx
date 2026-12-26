import type { StepKey } from '@apps/dashboard/src/lib/first-steps.js';
import { setTour } from '@apps/dashboard/src/lib/first-steps.js';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import { useTour } from './context.js';
import { TourTip } from './TourTip.js';

// The balloon under the page's path (#1438): the workspace is ready, or
// what this integration's page is for is done and the rest is elsewhere.

const DONE: Record<StepKey, string> = {
  workspace: 'El workspace está listo',
  code: 'El código está listo',
  issues: 'Los issues están listos',
  agent: 'El agente está listo',
};

export function PageTip({ of }: { of: readonly StepKey[] }) {
  const tour = useTour();
  const shell = useShell();
  if (tour.ready)
    return (
      <TourTip
        step="ready"
        title={`${tour.setup?.workspace?.name ?? 'El workspace'} ya toma trabajo`}
        under
        act={{
          text: 'Ir a Hoy',
          primary: true,
          run: () => {
            setTour(false);
            shell.openToday();
          },
        }}
      >
        Código, issues y agente están conectados.
      </TourTip>
    );

  const last = of[of.length - 1];
  if (!last || !tour.step || of.includes(tour.step)) return null;

  return (
    <TourTip step={tour.step} title={DONE[last]} under act={{ text: 'Volver al workspace', primary: true, run: tour.next }}>
      Lo que falta se conecta desde la página del workspace.
    </TourTip>
  );
}
