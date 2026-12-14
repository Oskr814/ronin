import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { ApiError, client, ok } from '@apps/dashboard/src/api.js';
import { explored, useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { hhmm, repoShort } from '@apps/dashboard/src/lib/format.js';
import { at, rowOf, useExplorations } from './model.js';

// Explorar ahora (#155, 3/4): how many functions, for how long, whether it
// stands for tonight's run, and where (#376) — as at night (ronin chooses),
// functions picked from the inventory, or a request in words that ronin
// turns into functions and what to look at in each. The shell opens it on
// its own (the app's page and its exploration PR's head open it), and
// unmounts it on `onClose`.

type Where = 'noche' | 'funciones' | 'foco';
const WHERE: Array<[Where, string, string]> = [
  [
    'noche',
    'Como de noche',
    'ronin elige: primero las nuevas y las que cambiaron, después las marcadas alta, la que hace más tiempo que no se explora, y una al azar.',
  ],
  ['funciones', 'Estas funciones', 'Se eligen del inventario de la aplicación.'],
  ['foco', 'Un foco en palabras', 'Cuentas qué mirar; ronin elige las funciones que tocan eso y qué revisar en cada una.'],
];
const FOCUS_MAX = 4000;
const inventoryOf = (repo: string, app: string) => ok(client.api.explorations[':owner'][':name'][':app'].inventory.$get(at(repo, app)));

export function ExploreNow({ repo, app, onClose }: { repo: string; app: string; onClose: () => void }) {
  const shell = useShell();
  const queryClient = useQueryClient();
  const r = rowOf(useExplorations(), repo, app);
  const pr = useWords()(repo).change;
  const [n, setN] = useState(3);
  const [hours, setHours] = useState<number | null>(2);
  const [tonight, setTonight] = useState(true);
  const [where, setWhere] = useState<Where>('noche');
  const [picked, setPicked] = useState<string[]>([]);
  const [focus, setFocus] = useState('');
  // The inventory, only once it's asked for: the same query as the app's Inventario.
  const inventory = useQuery({ queryKey: ['exploration-inventory', repo, app], queryFn: () => inventoryOf(repo, app), enabled: where === 'funciones' });
  const live = (inventory.data?.funciones ?? []).filter((f) => !f.retirada);
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : p.length < 10 ? [...p, id] : p));
  const missing = where === 'funciones' ? picked.length === 0 : where === 'foco' ? !focus.trim() : false;
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const yes = useRef<HTMLButtonElement>(null);
  useEffect(() => yes.current?.focus(), []);

  const close = () => {
    if (!sending) onClose();
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  });

  async function send() {
    if (sending || missing) return;
    setSending(true);
    setError(null);
    try {
      // Until when it may go, and the night it stands for: Hono's client loses them, all optional.
      const done: { until?: string; night?: string } = await ok(
        client.api.explorations[':owner'][':name'][':app'].run.$post({
          ...at(repo, app),
          json: {
            maxFunctions: where === 'funciones' ? picked.length : n,
            hours,
            tonight,
            ...(where === 'funciones' ? { functions: picked } : {}),
            ...(where !== 'noche' && focus.trim() ? { focus: focus.trim() } : {}),
          },
        }),
      );
      shell.toast(
        `ronin está levantando ${app} para explorarla${done.until ? ` hasta las ${hhmm(done.until)}` : ''}.${done.night ? ' Esta noche no corre otra.' : ''} La corrida se sigue en Corridas.`,
      );
      // Its runs are read again, the new one among them.
      void queryClient.resetQueries({ queryKey: ['exploration-runs'] });
      explored(repo, app);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        shell.unauthorized(e.message);
        return;
      }
      setSending(false);
      setError(`No se pudo: ${(e as Error).message}`);
    }
  }

  return (
    <div
      className="scrim"
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className="dlg" role="dialog" aria-modal="true" aria-labelledby="xn-t">
        <h2 id="xn-t">Explorar {app} ahora</h2>
        <p className="help">{r?.pr ? `Lo que encuentre se suma ${pr.to} ${pr.ref(r.pr.number)}.` : `Si encuentra algo, abre ${pr.the} de exploración.`}</p>
        <fieldset className="ni-after">
          <legend>Dónde</legend>
          {WHERE.map(([id, label, help]) => (
            <label key={id} className="check">
              <input type="radio" name="xn-where" value={id} checked={where === id} onChange={() => setWhere(id)} />
              <span>
                {label}
                <small>{help}</small>
              </span>
            </label>
          ))}
        </fieldset>
        {where === 'funciones' && (
          <div className="xn-fns" id="xn-fns">
            {inventory.isPending ? (
              <p className="note">Leyendo el inventario…</p>
            ) : inventory.error ? (
              <p className="bad">No se pudo leer el inventario: {(inventory.error as Error).message}</p>
            ) : live.length === 0 ? (
              <p className="note">{inventory.data?.error ?? 'El inventario está vacío: la primera corrida lo arma.'}</p>
            ) : (
              live.map((f) => (
                <label key={f.id} className="check">
                  <input
                    type="checkbox"
                    value={f.id}
                    checked={picked.includes(f.id)}
                    disabled={!picked.includes(f.id) && picked.length >= 10}
                    onChange={() => toggle(f.id)}
                  />
                  <span>
                    {f.nombre}
                    <small>
                      <code>{f.id}</code>
                      {f.ultima ? ` · explorada ${f.ultima}` : ' · nunca explorada'}
                      {f.prioridad !== 'normal' ? ` · ${f.prioridad}` : ''}
                    </small>
                  </span>
                </label>
              ))
            )}
          </div>
        )}
        {where !== 'noche' && (
          <label className="field">
            <span>{where === 'foco' ? 'Qué mirar' : 'En qué fijarse (opcional)'}</span>
            <textarea
              id="xn-focus"
              rows={4}
              maxLength={FOCUS_MAX}
              placeholder={
                where === 'foco'
                  ? 'Por ejemplo: los formularios de alta ocupan mucho en el teléfono; propón cómo compactar cada campo'
                  : 'Por ejemplo: solo cómo se ven en mobile'
              }
              value={focus}
              onChange={(e) => setFocus(e.target.value)}
            />
          </label>
        )}
        <div className="xn-row">
          {where === 'funciones' ? (
            <div className="field">
              <span>Funciones</span>
              <p className="note" id="xn-count">
                {picked.length ? `${picked.length} elegida${picked.length === 1 ? '' : 's'}` : 'Ninguna elegida'} (hasta 10)
              </p>
            </div>
          ) : (
            <label className="field">
              <span>{where === 'foco' ? 'Funciones, como mucho' : 'Funciones'}</span>
              <select id="xn-n" value={String(n)} onChange={(e) => setN(Number(e.target.value))}>
                {[1, 2, 3, 4, 5, 8, 10].map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="field">
            <span>Tope de tiempo</span>
            <select id="xn-h" value={hours ? String(hours) : ''} onChange={(e) => setHours(e.target.value ? Number(e.target.value) : null)}>
              <option value="1">1 hora</option>
              <option value="2">2 horas</option>
              <option value="4">4 horas</option>
              <option value="">Sin tope</option>
            </select>
          </label>
        </div>
        <label className="check">
          <input type="checkbox" id="xn-night" checked={tonight} onChange={(e) => setTonight(e.target.checked)} />
          <span>
            Cuenta como la de esta noche
            <small id="xn-why">
              {tonight
                ? 'Esta noche no corre otra de esta aplicación: el límite semanal del agente es el mismo que usa el trabajo de día.'
                : 'Esta noche corre otra igual, con otras funciones.'}
            </small>
          </span>
        </label>
        <p className="help">
          Usa la cuenta del agente de {repoShort(repo)}, la misma del trabajo de día. Corre aparte, como de noche, y queda en <i>Corridas</i> a tu nombre.
        </p>
        <p className="bad" id="xn-err" hidden={!error}>
          {error ?? ''}
        </p>
        <div className="foot-d">
          <button className="btn-s" id="xn-no" onClick={close}>
            Cancelar
          </button>
          <button className="btn-s primary" id="xn-yes" ref={yes} disabled={sending || missing} onClick={() => void send()}>
            {sending ? 'Lanzando…' : 'Explorar'}
          </button>
        </div>
      </div>
    </div>
  );
}
