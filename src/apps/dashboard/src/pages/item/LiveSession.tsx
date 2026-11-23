import { useState } from 'react';
import { useSession, useWords, type ItemView } from '@apps/dashboard/src/shell/hooks.js';
import { showDoc } from '@apps/dashboard/src/shell/state.js';
import { Dot } from '@apps/dashboard/src/lib/runs.js';
import { defaultMessage, useLive, useLiveActions, type LiveRequest } from '@apps/dashboard/src/lib/live.js';
import { short } from '@ui/time.js';
import { sameLogin } from './model.js';

// A live edit session on the PR's preview (#752), in its Preview tab: what
// it's left so far, and, for its owner, finishing or discarding it. The
// changes themselves are read in Archivos.

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const took = (ms: number) =>
  ms >= 60_000 ? `${Math.floor(ms / 60_000)}:${String(Math.round((ms % 60_000) / 1000)).padStart(2, '0')}` : `${Math.round(ms / 1000)} s`;

export function LiveSession({ v, id }: { v: ItemView; id: string }) {
  const session = useSession();
  const w = useWords()(v.item.repo);
  const { data } = useLive(id);
  const actions = useLiveActions(id);
  const [closing, setClosing] = useState<null | 'finish' | 'discard'>(null);
  const [amend, setAmend] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (!data) return null;

  const s = data.session;
  const requests = data.requests;
  const mine = sameLogin(s.owner, session.me);
  const done = requests.filter((r) => r.status === 'done' || r.status === 'stopped').length;
  const add = s.files.reduce((n, f) => n + f.additions, 0);
  const del = s.files.reduce((n, f) => n + f.deletions, 0);
  const open = s.status === 'open';
  const subject = { subject: v.item.title };

  const start = (what: 'finish' | 'discard') => {
    setError('');
    setAmend(false);
    setMessage(defaultMessage(requests, null));
    setClosing(what);
  };
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
      setClosing(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo. Se puede volver a intentar.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section>
      <h2>
        Sesión en vivo{' '}
        <span className="m">
          · de {s.owner}
          {mine ? ' (tú)' : ''} · última actividad hace {short(Date.now() - Date.parse(s.activeAt))}
        </span>
      </h2>
      <div className="pvt-card">
        <div className="lv-stat">
          <div>
            <b>{done}</b>
            <span>{done === 1 ? 'pedido' : 'pedidos'}</span>
          </div>
          <div>
            <b>{s.files.length}</b>
            <span>sin guardar</span>
          </div>
          <div>
            <b className="mono a">+{add}</b>
            <b className="mono d">−{del}</b>
            <span>líneas</span>
          </div>
          <div>
            <b>{took(s.agentMs)}</b>
            <span>del agente · US${s.costUsd.toFixed(2).replace('.', ',')}</span>
          </div>
        </div>
        {closing ? (
          <div className="lv-close">
            {closing === 'discard' ? (
              <p>
                Se pierden {plural(s.files.length, 'archivo sin guardar', 'archivos sin guardar')} y la preview vuelve a como está {w.change.the}.
              </p>
            ) : s.files.length === 0 ? (
              <p>No hay cambios sin guardar: la sesión se cierra sin tocar {w.change.the}.</p>
            ) : (
              <>
                <p>
                  {s.files.length === 1 ? 'El archivo sin guardar se aplica' : `Los ${s.files.length} archivos sin guardar se aplican`} {w.change.to}, en{' '}
                  <span className="mono">{s.headRef}</span>. Después siguen la review interna y el CI, y la preview se actualiza a ese commit.
                </p>
                <div className="lv-how" role="radiogroup">
                  {[false, true].map((a) => (
                    <label key={String(a)} className={`lv-opt${amend === a ? ' on' : ''}`}>
                      <input
                        type="radio"
                        name="lv-how"
                        checked={amend === a}
                        onChange={() => {
                          setAmend(a);
                          setMessage(defaultMessage(requests, a ? subject : null));
                        }}
                      />
                      <span>
                        <b>{a ? 'Corregir el último commit' : 'Un commit nuevo'}</b>
                        <span>
                          {a
                            ? 'Suma los cambios al último commit y reescribe la rama con push forzado. Quien tenga la rama en su máquina tiene que traerla de nuevo.'
                            : `Encima del último commit ${w.change.of}.`}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
                <label className="lv-msg">
                  Mensaje del commit
                  <textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={5} />
                </label>
              </>
            )}
            {error && <p className="pvt-note bad">{error}</p>}
            <div className="lv-close-a">
              <button className="btn-s" disabled={busy} onClick={() => setClosing(null)}>
                Volver
              </button>
              {closing === 'finish' ? (
                <button className="btn-s primary" disabled={busy} onClick={() => void run(() => actions.finish(message, amend))}>
                  {busy ? 'Subiendo…' : s.files.length === 0 ? 'Finalizar' : amend ? 'Corregir y finalizar' : 'Hacer commit y finalizar'}
                </button>
              ) : (
                <button className="btn-s danger" disabled={busy} onClick={() => void run(actions.discard)}>
                  {busy ? 'Descartando…' : 'Descartar todo'}
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="pvt-acts">
            {mine && open && (
              <>
                <button className="btn-s primary" onClick={() => start('finish')}>
                  Finalizar sesión
                </button>
                <button className="btn-s danger" disabled={s.files.length === 0} onClick={() => start('discard')}>
                  Descartar
                </button>
              </>
            )}
            {!mine && <span className="pvt-note">Solo {s.owner} pide cambios, finaliza o descarta en esta sesión.</span>}
            {s.status === 'starting' && <span className="pvt-note">La sesión se está abriendo.</span>}
            {s.status === 'finishing' && <span className="pvt-note">La sesión está terminando.</span>}
            {s.files.length > 0 && (
              <button className="link lv-see" onClick={() => showDoc(v.item.id, 'files')}>
                Ver los cambios en Archivos →
              </button>
            )}
          </div>
        )}
      </div>
      {requests.length > 0 && <Requests requests={requests} />}
    </section>
  );
}

function Requests({ requests }: { requests: LiveRequest[] }) {
  const state = (r: LiveRequest) =>
    r.status === 'working'
      ? { dot: 'run', w: 'en curso' }
      : r.status === 'undone'
        ? { dot: 'idle', w: 'deshecho' }
        : r.status === 'stopped'
          ? { dot: 'warn', w: 'detenido' }
          : r.status === 'failed'
            ? { dot: 'crit', w: 'no se pudo' }
            : { dot: 'ok', w: r.endedAt ? took(Date.parse(r.endedAt) - Date.parse(r.startedAt)) : '' };
  return (
    <div className="pvt-card">
      <ol className="pvt-tl">
        {requests.map((r) => {
          const st = state(r);
          return (
            <li key={r.n} className={r.status === 'undone' ? 'lv-undone' : ''}>
              <Dot cls={st.dot} />
              <span className="t">
                {r.text}
                {r.pick && <code className="lv-pick">{r.pick.label}</code>}
              </span>
              <span className="w">{st.w}</span>
              {r.reply && <span className="d">{r.reply.replace(/`/g, '')}</span>}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
