import { Card } from '@ui/components/conversation/Card.js';
import type { Detail } from '../api.js';

// The prototype of a request (#1467), last in its conversation: it opens
// whole in a tab, with the chat over it to ask for changes and see them
// there while it's still to be decided.
export function Prototype({ d }: { d: Detail }) {
  if (!d.prototype) return null;

  const { round, version, edits } = d.prototype;

  return (
    <Card
      title="Prototipo"
      sub={version > 1 ? <span className="m">v{version}</span> : undefined}
      actions={
        <button type="button" className="btn-s" onClick={() => window.open(`/api/portal/requests/${d.number}/prototypes/${round}/live`, '_blank')}>
          {edits ? 'Editar en vivo' : 'Ver el prototipo'}
        </button>
      }
    >
      <p>
        {d.changing
          ? 'Se está haciendo un cambio.'
          : edits
            ? 'Se abre en otra pestaña. Ahí se pueden pedir ajustes y ver cómo queda.'
            : 'Se abre en otra pestaña.'}
      </p>
    </Card>
  );
}
