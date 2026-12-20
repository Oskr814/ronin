import type { ReactNode } from 'react';
import { type SnapshotItem, useSnapshot } from '@apps/dashboard/src/shell/hooks.js';
import { hhmm, when } from '@apps/dashboard/src/lib/format.js';
import type { Action } from '@apps/dashboard/src/pages/item/model.js';
import { short } from '@ui/time.js';

// What keeps the item from going on, in bars under its head, on every tab:
// a person paused it, it's blocked, or its repo's agent is out of quota.
// Each with the button that solves it, for who can.

type Pick = (action: Action) => void;

export function Notices({ item, unblock, resume, pick }: { item: SnapshotItem; unblock?: Action; resume?: Action; pick: Pick }) {
  return (
    <>
      <Paused item={item} resume={resume} pick={pick} />
      <Blocked item={item} unblock={unblock} pick={pick} />
      <QuotaWait item={item} />
    </>
  );
}

const Bar = ({ calm, action, button, pick, children }: { calm?: boolean; action?: Action; button?: string; pick?: Pick; children: ReactNode }) => (
  <div className={`blockbar${calm ? ' calm' : ''}`} role="status">
    <div className="why">{children}</div>
    {action && pick && (
      <button className="btn-s primary" onClick={() => pick(action)}>
        {button}
      </button>
    )}
  </div>
);

const since = (at: string) => {
  const ago = short(Date.now() - Date.parse(at));
  return ago === 'recién' ? ago : `hace ${ago}`;
};

function Blocked({ item, unblock, pick }: { item: SnapshotItem; unblock?: Action; pick: Pick }) {
  if (item.status !== 'blocked' && !unblock) return null;
  const why =
    item.block?.reason ??
    (item.status === 'blocked'
      ? 'ronin no guardó el motivo en este runner (puede ser de antes del tablero): está en el email del bloqueo.'
      : 'ronin espera a una persona.');

  return (
    <Bar action={unblock} button="Destrabar" pick={pick}>
      <b>Bloqueado{item.block ? ` ${since(item.block.at)}` : ''}.</b> {why}
      {item.block?.excerpt ? <span className="ask">{item.block.excerpt}</span> : null}
    </Bar>
  );
}

// A work a person paused (#973): who, since when and why, and what the pause does.
function Paused({ item, resume, pick }: { item: SnapshotItem; resume?: Action; pick: Pick }) {
  const paused = item.paused;
  if (!paused) return null;

  return (
    <Bar calm action={resume} button="Reanudar" pick={pick}>
      <b>
        Pausado por {paused.by ?? 'alguien del equipo'} {since(paused.at)}.
      </b>{' '}
      {paused.reason}
      <span className="ask">
        ronin no lanza nada de este trabajo: ni la siguiente parte ni la review interna. Lo que ya está abierto se puede revisar y mergear.
        {item.status === 'blocked' ? ' Al reanudarlo, sigue bloqueado hasta Destrabar.' : ''}
      </span>
    </Bar>
  );
}

// Its repo's agent account is out of quota (#508): nothing of it starts,
// and nothing counts an attempt, until when. Or it lost its login (#921):
// the same wait, until someone signs it in again, as its agent says.
function QuotaWait({ item }: { item: SnapshotItem }) {
  const wait = (useSnapshot().quotaWaits ?? []).find((w) => w.repo === item.repo);
  if (!wait || item.status === 'blocked' || item.github === 'closed' || item.github === 'merged') return null;

  if ('login' in wait && wait.login) {
    return (
      <Bar>
        <b>Espera que se vuelva a iniciar sesión.</b> La cuenta del agente del repositorio perdió su sesión. ronin no lanza agentes hasta que vuelva, y esperar
        no gasta intentos. {withCode(wait.hint ?? '')} ronin vuelve a probar a las {hhmm(wait.resetAt)}.
      </Bar>
    );
  }

  const window = wait.window === 'seven_day' ? 'Se agotó la cuota semanal' : wait.window === 'five_hour' ? 'Se agotó la ventana de 5 h' : 'Se agotó la cuota';
  return (
    <Bar>
      <b>Espera cuota del agente hasta {when(wait.resetAt)}.</b> {window} de la cuenta del repositorio: ronin no lanza agentes hasta entonces, y esperar no
      gasta intentos.
      {wait.resetEstimated ? ' La hora es estimada: ronin vuelve a probar entonces.' : ''}
    </Bar>
  );
}

// The agent's hint, with its commands (between backticks) as code.
function withCode(text: string) {
  return text.split('`').map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part));
}
