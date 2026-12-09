import { hhmm, when } from '@apps/dashboard/src/lib/format.js';
import { type Item, S } from '../state.js';

// Its repo's agent account is out of quota (#508): nothing of it starts,
// and nothing counts an attempt, until when. Or it lost its login (#921):
// the same wait, until someone signs it in again, as its agent says.
export function QuotaWait({ item }: { item: Item }) {
  const wait = (S.snap?.quotaWaits ?? []).find((w) => w.repo === item.repo);
  if (!wait || item.status === 'blocked' || item.github === 'closed' || item.github === 'merged') return null;

  if ('login' in wait && wait.login) {
    return (
      <section>
        <h3>Espera que se vuelva a iniciar sesión</h3>
        <div className="why">
          <b>La cuenta del agente del repositorio perdió su sesión.</b> ronin no lanza agentes hasta que vuelva, y esperar no gasta intentos.{' '}
          {withCode(wait.hint ?? '')} ronin vuelve a probar a las {hhmm(wait.resetAt)}.
        </div>
      </section>
    );
  }

  const window = wait.window === 'seven_day' ? 'Se agotó la cuota semanal' : wait.window === 'five_hour' ? 'Se agotó la ventana de 5 h' : 'Se agotó la cuota';
  return (
    <section>
      <h3>Espera cuota del agente</h3>
      <div className="why">
        <b>Hasta {when(wait.resetAt)}.</b> {window} de la cuenta del repositorio: ronin no lanza agentes hasta entonces, y esperar no gasta intentos.
        {wait.resetEstimated ? ' La hora es estimada: ronin vuelve a probar entonces.' : ''}
      </div>
    </section>
  );
}

// The agent's hint, with its commands (between backticks) as code.
function withCode(text: string) {
  return text.split('`').map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part));
}
