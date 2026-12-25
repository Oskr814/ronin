import { TourTip } from '@apps/dashboard/src/pages/settings/components/Tour/TourTip.js';

// The tour at the levels (#1438): of a gateway just added, or of an account
// connected without them.
export function LevelsTip() {
  return (
    <TourTip step="agent" title="Revisa los niveles">
      Las tareas simples usan Rápido; las difíciles, Avanzado.
    </TourTip>
  );
}
