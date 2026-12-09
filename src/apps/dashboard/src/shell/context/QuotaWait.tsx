import { when } from '@apps/dashboard/src/lib/format.js';
import { type Item, S } from '../state.js';

// Its repo's Claude account is out of quota (#508): nothing of it starts,
// and nothing counts an attempt, until when.
export function QuotaWait({ item }: { item: Item }) {
  const wait = (S.snap?.quotaWaits ?? []).find((w) => w.repo === item.repo);
  if (!wait || item.status === 'blocked' || item.github === 'closed' || item.github === 'merged') return null;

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
