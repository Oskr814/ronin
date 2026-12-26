import { ago, useNow } from '@ui/time.js';
import { MoreActions } from '@apps/dashboard/src/lib/MoreActions.js';
import { Steps } from '@apps/dashboard/src/pages/requests/components/Steps.js';
import type { Detail, Me } from '../api.js';
import { agreed, hhmm, historyText, stageOf, stateOf } from '../model.js';
import type { Deciding } from './Decide.js';
import { Follow } from './Follow.js';
import { Now } from './Now.js';

// A request's page for the person who asked (#1467): where it is, what
// comes next, what was agreed and what happened. Another person's, only to read it.
export function Request({
  d,
  mails,
  chatShown,
  onDecide,
  toList,
}: {
  d: Detail;
  mails: Me['mails'];
  chatShown: boolean;
  onDecide: (how: Deciding) => void;
  toList: () => void;
}) {
  const now = useNow();
  const [cls, label] = stateOf(d);
  const rows = agreed(d);
  // From Desarrollo on, the steps say it already.
  const said = d.advance !== null && !d.replyToTeam;

  return (
    <>
      <div className="head pd-head">
        <div className="crumb">
          <button className="link" onClick={toList}>
            Mis pedidos
          </button>{' '}
          / {d.appName}
        </div>
        <div className="row">
          <h1>
            {d.title} <span className="n">P-{d.number}</span>
          </h1>
          {d.asker && (d.followable || d.following) && <Follow d={d} />}
          {d.cancellable && <MoreActions items={[{ id: 'cancel', label: 'Cancelar el pedido', danger: true, onPick: () => onDecide('cancel') }]} />}
        </div>
        <div className="state">
          {!said && <span className={`chip ${cls}`}>{label}</span>}
          {d.prioritized && <span className="pd-tag prio">Prioritario</span>}
          {d.kind === 'error' && <span className="pd-tag">Reporte de error</span>}
          <span className="m">
            {d.asker ? `lo pidió ${d.asker}` : 'abierto'} {ago(d.createdAt, now)}
          </span>
        </div>
        <Steps {...stageOf(d)} />
      </div>
      <div className="pd-body mr-one">
        <div className="pd-cols">
          <div className="pd-main">
            {!d.asker && <Now d={d} mails={mails} chatShown={chatShown} onDecide={onDecide} />}
            {rows.length > 0 && (d.asker || d.status !== 'confirming') && (
              <div className="pd-card">
                <h3>Lo acordado</h3>
                <dl className="kv">{rows.map(([topic, decision], i) => [<dt key={`t${i}`}>{topic}</dt>, <dd key={`d${i}`}>{decision}</dd>])}</dl>
              </div>
            )}
            <div className="pd-card">
              <h3>Actividad</h3>
              <ul className="mr-log">
                {[...d.history].reverse().map((h, i) => (
                  <li key={i}>
                    <span className="m">{hhmm(h.at)}</span>
                    <span>{historyText(h.step, d.asker !== null)}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
