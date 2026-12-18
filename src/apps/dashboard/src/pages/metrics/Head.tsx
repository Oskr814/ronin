import type { ReactNode } from 'react';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';

// A tab without a workspace (#662: before the first one): nothing to measure.
export function NoWorkspace({ head }: { head: ReactNode }) {
  return (
    <div className="today mt">
      {head}
      <div className="empty">Sin un workspace no hay nada que medir.</div>
    </div>
  );
}

// The head of the tabs of Métricas: the title, what the tab is about, its
// filters, and the tabs, each at its own address (/metricas,
// /metricas/pedidos, /metricas/suscripcion), which the shell routes.
export function Head({ tab, lead, filters }: { tab: 'trabajo' | 'pedidos' | 'autonomia' | 'suscripcion'; lead: string; filters: ReactNode }) {
  const shell = useShell();
  return (
    <>
      <div className="mt-top">
        <div>
          <h1>Métricas</h1>
          <p className="lead">{lead}</p>
        </div>
        {filters}
      </div>
      <div className="doctabs mt-tabs" role="tablist">
        <button className="doctab" role="tab" aria-selected={tab === 'trabajo'} onClick={() => shell.openMetrics('trabajo')}>
          Trabajo
        </button>
        <button className="doctab" role="tab" aria-selected={tab === 'pedidos'} onClick={() => shell.openMetrics('pedidos')}>
          Pedidos
        </button>
        <button className="doctab" role="tab" aria-selected={tab === 'autonomia'} onClick={() => shell.openMetrics('autonomia')}>
          Autonomía
        </button>
        <button className="doctab" role="tab" aria-selected={tab === 'suscripcion'} onClick={() => shell.openMetrics('suscripcion')}>
          Suscripción
        </button>
      </div>
    </>
  );
}
