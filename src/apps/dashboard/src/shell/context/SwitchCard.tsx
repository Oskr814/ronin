import { Card } from '@ui/components/conversation/Card.js';
import type { ChatView } from '@apps/dashboard/src/lib/chat/api.js';

// Another agent connection that can't go on with the session (#1302): ronin
// hands it what was said, and it starts without the cache. Asked first,
// with about what it costs.

const thousands = (tokens: number) => (tokens < 1000 ? 'Menos de mil tokens' : `Unos ${Math.round(tokens / 1000)} mil tokens`);

// Whether moving to `agent` needs asking: it doesn't go on, and there's something to hand.
export function asksFirst(view: ChatView, agent: string): boolean {
  const to = view.options.agents?.find((a) => a.id === agent);

  return Boolean(view.id && to && !to.keeps && view.session.handover > 0);
}

export function SwitchCard({ view, agent, onCancel, onSwitch }: { view: ChatView; agent: string; onCancel: () => void; onSwitch: () => void }) {
  const agents = view.options.agents ?? [];
  const to = agents.find((a) => a.id === agent);
  const from = agents.find((a) => a.id === view.session.agent);
  if (!to) return null;

  return (
    <Card
      title={`Cambiar a ${to.name}`}
      data-switchcard
      actions={
        <>
          <button type="button" className="btn-s" onClick={onCancel}>
            Cancelar
          </button>
          <button type="button" className="btn-s primary" onClick={onSwitch}>
            Cambiar
          </button>
        </>
      }
    >
      <p>
        {to.name} no puede seguir la sesión{from ? ` de ${from.name}` : ''}: ronin le pasa lo que se dijo en esta conversación y empieza sin caché.
      </p>
      <p className="cv-cost">
        {thousands(view.session.handover)}. Los resultados de las herramientas no pasan: si hacen falta, ronin vuelve a leer los archivos.
      </p>
    </Card>
  );
}
