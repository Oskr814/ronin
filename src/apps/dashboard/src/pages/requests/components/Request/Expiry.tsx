import { when } from '@apps/dashboard/src/lib/format.js';
import { ago, short, useNow } from '@ui/time.js';
import { firstName, type Detail } from '@apps/dashboard/src/pages/requests/model.js';

// When a request waiting on the person expires (#404), and its reminder.
export function Expiry({ d }: { d: Detail }) {
  const now = useNow();
  const e = d.expiry;
  if (!e) return null;
  const left = Date.parse(e.expiresAt) - now;
  const whenLeft = left > 0 ? `en ${short(left)}` : 'en la próxima vuelta del tick';
  const who = firstName(d.person);
  const reminder = e.remindedAt
    ? ` Le llegó un recordatorio ${ago(e.remindedAt, now)}.`
    : e.remindAt
      ? ` Si no responde, le llega un recordatorio el ${when(e.remindAt)}.`
      : '';
  return (
    <div className="d pd-exp">
      {d.status === 'answered'
        ? `Se cierra solo el ${when(e.expiresAt)} (${whenLeft}) si ${who} no escribe.`
        : `Vence el ${when(e.expiresAt)} (${whenLeft}): sin respuesta, se cancela solo.${reminder}`}
    </div>
  );
}
