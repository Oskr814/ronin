import { useState } from 'react';
import { client, ok, type Snapshot } from '@apps/dashboard/src/api.js';
import { hhmm, when } from '@apps/dashboard/src/lib/format.js';
import { MoreActions } from '@apps/dashboard/src/lib/MoreActions.js';
import { itemParam } from '@apps/dashboard/src/pages/item/model.js';
import { reread, type SnapshotItem, useSession, useShell, useSnapshot } from '@apps/dashboard/src/shell/hooks.js';
import { sliceOfPage } from '@apps/dashboard/src/shell/sidebar/SliceMark.js';

type Wait = Snapshot['quotaWaits'][number];

// The item's agent account is out of quota (#508): nothing of it starts,
// and nothing counts an attempt, until when. Or it lost its login (#921):
// the same wait, until someone signs it in again, as its agent says. The
// workspace's other agents that can run now are offered to go on with.
export function QuotaWait({ item }: { item: SnapshotItem }) {
  const snap = useSnapshot();
  // A part's page waits as its work does.
  const work = (sliceOfPage(snap, item.id)?.issue ?? item).work;
  const wait = (snap.quotaWaits ?? []).find((w) => w.repo === item.repo && w.agent === work?.agent);
  if (!wait || item.status === 'blocked' || item.github === 'closed' || item.github === 'merged') return null;

  return (
    <div className="blockbar" role="status">
      <div className="why">
        <Why wait={wait} />
      </div>
      {work && item.status !== 'running' && <GoOn item={item} others={wait.others ?? []} />}
    </div>
  );
}

function Why({ wait }: { wait: Wait }) {
  const whose = wait.agent ? 'elegida para este trabajo' : 'del repositorio';
  if (wait.login) {
    return (
      <>
        <b>Espera que se vuelva a iniciar sesión.</b> La cuenta {whose} perdió su sesión. No se lanzan agentes hasta que vuelva, y esperar no gasta intentos.{' '}
        {withCode(wait.hint ?? '')} Se vuelve a probar a las {hhmm(wait.resetAt)}.
      </>
    );
  }

  const window = wait.window === 'seven_day' ? 'Se agotó la cuota semanal' : wait.window === 'five_hour' ? 'Se agotó la ventana de 5 h' : 'Se agotó la cuota';

  return (
    <>
      <b>Espera cuota del agente hasta {when(wait.resetAt)}.</b> {window} de la cuenta {whose}: no se lanzan agentes hasta entonces, y esperar no gasta
      intentos.
      {wait.resetEstimated ? ' La hora es estimada: se vuelve a probar entonces.' : ''}
    </>
  );
}

// One button with a single agent to go on with; a menu with several.
function GoOn({ item, others }: { item: SnapshotItem; others: Wait['others'] }) {
  const shell = useShell();
  const session = useSession();
  const [asking, setAsking] = useState(false);
  if (!others.length || !session.can(item.repo, 'acciones')) return null;

  const goOn = async (agent: Wait['others'][number]) => {
    setAsking(true);
    try {
      await ok(client.api.items[':id'].agent.$post({ param: itemParam(item.id), json: { agent: agent.id } }));
      shell.toast(`El trabajo continúa con ${agent.name}.`);
      await reread(item.id);
    } catch (error) {
      shell.toast(`No se pudo cambiar de agente: ${(error as Error).message}`);
    } finally {
      setAsking(false);
    }
  };

  return (
    <MoreActions
      name="la espera de cuota"
      items={others.map((a) => ({ id: `agent-${a.id}`, label: `Continuar con ${a.name}`, disabled: asking, onPick: () => void goOn(a) }))}
    />
  );
}

// The agent's hint, with its commands (between backticks) as code.
function withCode(text: string) {
  return text.split('`').map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part));
}
