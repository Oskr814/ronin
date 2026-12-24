import type { ReactNode } from 'react';
import { type SnapshotItem, useShell, useSnapshot, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { shortKey } from '@apps/dashboard/src/lib/projects.js';
import { groupSlices, sliceOfPage } from '@apps/dashboard/src/shell/sidebar/SliceMark.js';
import { openSliceOf } from '@apps/dashboard/src/shell/state.js';
import { FailingChecks } from '@apps/dashboard/src/lib/CheckName.js';
import { hhmm, when } from '@apps/dashboard/src/lib/format.js';
import type { Action } from '@apps/dashboard/src/pages/item/model.js';
import { short } from '@ui/time.js';
import { Unassigned } from './Unassigned.js';

// What keeps the item from going on, in bars under its head, on every tab:
// a person paused it, it's blocked, or its repo's agent is out of quota;
// and, last, an issue its tracker shows without its responsible.
// Each with the button that solves it, for who can.

type Pick = (action: Action) => void;

export function Notices({ item, unblock, resume, pick }: { item: SnapshotItem; unblock?: Action; resume?: Action; pick: Pick }) {
  return (
    <>
      <Paused item={item} resume={resume} pick={pick} />
      <Blocked item={item} unblock={unblock} pick={pick} />
      <SliceBlocked item={item} />
      <QuotaWait item={item} />
      <Unassigned item={item} />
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
  const w = useWords()(item.repo);
  if (item.status !== 'blocked' && !unblock) return null;
  const block = item.block;
  const ago = block ? ` ${since(block.at)}` : '';
  // The slice that stopped (#1189), with its page, of a work with several.
  const slice = block?.slice ? groupSlices(item).find((s) => s.index === block.slice!.index) : undefined;
  const where = block?.slice ? (
    <>
      {' '}
      en la parte {block.slice.index + 1},{' '}
      {slice && (slice.issue || slice.prNumber !== null) ? (
        <button type="button" className="lnk" onClick={() => void openSliceOf(item, slice)}>
          {block.slice.title}
        </button>
      ) : (
        <i>{block.slice.title}</i>
      )}
    </>
  ) : null;

  // Something only a person can do: what, and where; done, the work goes on from there.
  if (block?.waitingFor === 'task') {
    const pr = slice?.prNumber ?? prNumberOf(block.prUrl);

    return (
      <Bar action={unblock} button="Marcar como hecho" pick={pick}>
        <b>
          Falta que alguien haga esto{block.at && since(block.at) !== 'recién' ? `, desde ${since(block.at)}` : ''}
          {where && ','}
          {where}.
        </b>{' '}
        {block.excerpt}
        {pr !== null && <span className="ask">Al marcarlo como hecho, el trabajo sigue desde {w.change.ref(pr)}, sin rehacer la parte.</span>}
      </Bar>
    );
  }

  const why =
    block?.waitingFor === 'answer'
      ? block.questions?.length
        ? 'Falta una respuesta para seguir.'
        : (block.excerpt ?? block.reason)
      : (block?.reason ??
        (item.status === 'blocked'
          ? 'No se guardó el motivo en este runner (puede ser de antes del tablero): está en el email del bloqueo.'
          : 'Espera a una persona.'));
  // With questions, what it reported goes under them; else it's the reason.
  const excerpt = block?.waitingFor === 'answer' ? (block.questions?.length ? block.excerpt : undefined) : block?.excerpt;

  return (
    <Bar action={unblock} button="Destrabar" pick={pick}>
      <b>
        Bloqueado{ago}
        {where}.
      </b>{' '}
      {why}
      {block?.checks?.length ? <FailingChecks checks={block.checks} /> : null}
      {excerpt ? <span className="ask">{excerpt}</span> : null}
    </Bar>
  );
}

// On the page of the slice that stopped (#1189): what its work waits for,
// and the way to its page, where it's answered.
function SliceBlocked({ item }: { item: SnapshotItem }) {
  const shell = useShell();
  const w = useWords()(item.repo);
  const sliced = sliceOfPage(useSnapshot(), item.id);
  const work = sliced?.issue;
  const block = work?.status === 'blocked' ? work.block : undefined;
  if (!work || !block?.slice || block.slice.index !== sliced.slice.index) return null;
  const ref = work.number !== undefined ? w.issue.ref(work.number) : work.key ? shortKey(work.key) : work.title;

  return (
    <div className="blockbar" role="status">
      <div className="why">
        <b>
          {block.waitingFor === 'task' ? 'Falta que alguien haga algo' : 'Bloqueado'} en esta parte {since(block.at)}.
        </b>{' '}
        {block.excerpt ?? block.reason}
      </div>
      <button className="btn-s primary" onClick={() => shell.openItem(work.id)}>
        Abrir {ref}
      </button>
    </div>
  );
}

// A PR's number, from its URL.
const prNumberOf = (url?: string) => {
  const n = url ? /\/pull\/(\d+)/.exec(url)?.[1] : undefined;
  return n ? Number(n) : null;
};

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
        No se lanza nada de este trabajo: ni la siguiente parte ni la review interna. Lo que ya está abierto se puede revisar y mergear.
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
        <b>Espera que se vuelva a iniciar sesión.</b> La cuenta del agente del repositorio perdió su sesión. No se lanzan agentes hasta que vuelva, y esperar no
        gasta intentos. {withCode(wait.hint ?? '')} Se vuelve a probar a las {hhmm(wait.resetAt)}.
      </Bar>
    );
  }

  const window = wait.window === 'seven_day' ? 'Se agotó la cuota semanal' : wait.window === 'five_hour' ? 'Se agotó la ventana de 5 h' : 'Se agotó la cuota';
  return (
    <Bar>
      <b>Espera cuota del agente hasta {when(wait.resetAt)}.</b> {window} de la cuenta del repositorio: no se lanzan agentes hasta entonces, y esperar no gasta
      intentos.
      {wait.resetEstimated ? ' La hora es estimada: se vuelve a probar entonces.' : ''}
    </Bar>
  );
}

// The agent's hint, with its commands (between backticks) as code.
function withCode(text: string) {
  return text.split('`').map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part));
}
