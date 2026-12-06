import type { Detail } from '@apps/portal/src/api.js';
import { WORKING } from '@apps/portal/src/lib/text.js';

// What ronin is doing now, while it works. Reading the interview's answers
// takes seconds, not minutes (#225).
export function Working({ d }: { d: Detail }) {
  const last = d.messages.at(-1);
  const working =
    d.status === 'thinking' && last?.from === 'person' && (last.answers || last.correction)
      ? ['ronin está leyendo tus respuestas…', 'Suele tardar unos segundos.']
      : WORKING[d.status];
  if (!working) return null;
  return (
    <div className="working">
      <div className="spin" aria-hidden="true" />
      <div>
        {working[0]}
        <small>{working[1]}</small>
      </div>
    </div>
  );
}
