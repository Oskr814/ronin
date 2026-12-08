import { useState } from 'react';
import { useSession, useSnapshot, useWords, type ItemView } from '@apps/dashboard/src/shell/hooks.js';
import { decideKept, useLive, useLiveActions } from '@apps/dashboard/src/lib/live.js';
import { reread } from '@apps/dashboard/src/shell/hooks.js';
import { short } from '@ui/time.js';
import { sameLogin } from './model.js';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// The chat over the PR's preview (#752), in its Preview tab: who has it
// open, and closing it. Since #898, part 6b, what's asked there goes to the
// PR's companion, and its changes are in «Cambios pedidos a ronin», above.

export function LiveSession({ v, id }: { v: ItemView; id: string }) {
  const session = useSession();
  const { data } = useLive(id);
  const actions = useLiveActions(id);
  const admin = Boolean(useSnapshot().access?.admin);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (!data) return null;

  const s = data.session;
  const mine = sameLogin(s.owner, session.me);
  const close = async () => {
    setBusy(true);
    setError('');
    try {
      await actions.close();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo. Se puede volver a intentar.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section>
      <h2>
        Chat en la preview{' '}
        <span className="m">
          · de {s.owner}
          {mine ? ' (tú)' : ''} · última actividad hace {short(Date.now() - Date.parse(s.activeAt))}
        </span>
      </h2>
      <div className="pvt-card">
        <div className="pvt-acts">
          {s.status === 'starting' && <span className="pvt-note">El chat se está abriendo.</span>}
          {s.status === 'open' && (mine || admin) && (
            <button className="btn-s" disabled={busy} onClick={() => void close()}>
              {busy ? 'Cerrando…' : 'Cerrar el chat'}
            </button>
          )}
          <span className="pvt-note">
            {mine ? 'Lo que pides ahí' : `Lo que ${s.owner} pide ahí`} lo hace el compañero {useWords()(v.item.repo).change.of}, y queda en «Cambios pedidos a
            ronin». Cerrar el chat no toca esos cambios.
          </span>
          {error && <span className="pvt-note bad">{error}</span>}
        </div>
      </div>
    </section>
  );
}

// What a session that closed without finishing kept on a branch apart
// (#752), until its owner takes it up again, applies it to the PR or
// discards it. An administrator may discard it too.
type Kept = NonNullable<NonNullable<ItemView['item']['preview']>['kept']>;

export function KeptChanges({ v, kept }: { v: ItemView; kept: Kept }) {
  const session = useSession();
  const admin = Boolean(useSnapshot().access?.admin);
  const w = useWords()(v.item.repo);
  const [deciding, setDeciding] = useState<null | 'apply' | 'discard'>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const mine = sameLogin(kept.owner, session.me);
  const why =
    kept.reason === 'idle'
      ? 'La sesión se cerró por inactividad'
      : kept.reason === 'closed'
        ? `${kept.by ?? 'Un administrador'} cerró la sesión`
        : 'La sesión se cortó';
  const head = v.detail.data?.pr?.headRefName;
  const compare = head ? `https://github.com/${v.item.repo}/compare/${encodeURIComponent(head)}...${encodeURIComponent(kept.branch)}` : null;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
      setDeciding(null);
      await reread(v.item.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo. Se puede volver a intentar.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section>
      <h2>Cambios que quedaron de una sesión</h2>
      <div className="pvt-card">
        <div className="pvt-top">
          <div className="pvt-l1">
            <span className="chip warn">sin guardar</span>
            <span className="what">
              {plural(kept.files, 'archivo', 'archivos')} de la sesión de {kept.owner}
            </span>
            {kept.endedAt && <span className="when">se cerró hace {short(Date.now() - Date.parse(kept.endedAt))}</span>}
          </div>
          <p className="pvt-note">
            {why}. Sus cambios no están en {w.change.the}: quedaron en la rama <span className="mono">{kept.branch}</span>
            {compare && (
              <>
                {' '}
                (
                <a href={compare} target="_blank" rel="noopener">
                  verlos en GitHub ↗
                </a>
                )
              </>
            )}
            .
          </p>
        </div>
        {deciding ? (
          <div className="lv-close">
            {deciding === 'apply' ? (
              <>
                <p>
                  Van como un commit {w.change.to}, si no tiene commits nuevos desde que se guardaron. Si los tiene, conviene retomarlos en una sesión, que los
                  pone encima.
                </p>
                <label className="lv-msg">
                  Mensaje del commit
                  <textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={4} placeholder="Si lo dejas vacío, el del commit guardado" />
                </label>
              </>
            ) : (
              <p>Se borra la rama {kept.branch} y esos cambios se pierden.</p>
            )}
            {error && <p className="pvt-note bad">{error}</p>}
            <div className="lv-close-a">
              <button className="btn-s" disabled={busy} onClick={() => setDeciding(null)}>
                Volver
              </button>
              <button
                className={`btn-s ${deciding === 'apply' ? 'primary' : 'danger'}`}
                disabled={busy}
                onClick={() => void run(() => decideKept(kept.id, deciding, message))}
              >
                {busy ? (deciding === 'apply' ? 'Subiendo…' : 'Descartando…') : deciding === 'apply' ? 'Aplicar' : 'Descartar los cambios'}
              </button>
            </div>
          </div>
        ) : (
          <div className="pvt-acts">
            {mine && (
              <button className="btn-s primary" onClick={() => setDeciding('apply')}>
                Aplicar {w.change.to}
              </button>
            )}
            {(mine || admin) && (
              <button className="btn-s danger" onClick={() => setDeciding('discard')}>
                Descartar
              </button>
            )}
            {!mine && <span className="pvt-note">Solo {kept.owner} los aplica.</span>}
            {error && <span className="pvt-note bad">{error}</span>}
          </div>
        )}
      </div>
    </section>
  );
}
