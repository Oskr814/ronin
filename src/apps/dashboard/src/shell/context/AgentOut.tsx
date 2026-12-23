import { Card } from '@ui/components/conversation/Card.js';
import type { ChatView } from '@apps/dashboard/src/lib/chat/api.js';

// The conversation's agent connection can't take it now (#1302): no quota,
// no budget or no session. It waits, and another of the workspace's can go
// on with it: ronin hands it what was said.
export function AgentOut({ view, onPick }: { view: ChatView; onPick: (agent: string) => void }) {
  const agents = view.options.agents ?? [];
  const runs = agents.find((a) => a.id === view.session.agent);
  const others = agents.filter((a) => a !== runs && a.why === null);
  if (!runs?.why || !others.length) return null;

  return (
    <Card
      title={`${runs.name} no se puede usar ahora`}
      data-agentout
      actions={others.map((a) => (
        <button key={a.id} type="button" className="btn-s" onClick={() => onPick(a.id)}>
          Seguir con {a.name}
        </button>
      ))}
    >
      <p>{runs.why}. Esta conversación espera. Se puede seguir con otra conexión: ronin le pasa lo que se dijo.</p>
    </Card>
  );
}
