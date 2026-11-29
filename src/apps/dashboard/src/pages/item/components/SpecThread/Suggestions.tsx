import { type SnapshotItem, useSession, useShell } from '@apps/dashboard/src/shell/hooks.js';
import type { SpecMessage, SpecSession } from '@apps/dashboard/src/lib/spec.js';
import { send } from './send.js';

// The answers ronin suggests to its question: one sends it as the person's message.
export function Suggestions({ m, item, session }: { m: SpecMessage; item: SnapshotItem; session: SpecSession }) {
  const me = useSession();
  const shell = useShell();
  if (!me.can(item.repo, 'acciones')) return null;

  return (
    <div className="spec-chips" aria-label="Respuestas sugeridas">
      {m.suggestions.map((s, i) => (
        <button key={i} className="btn-s" onClick={() => void send(item, session, me.me, s.text, [], shell.toast)}>
          {s.text}
          {s.recommended && <span className="rec"> · recomendada</span>}
        </button>
      ))}
    </div>
  );
}
