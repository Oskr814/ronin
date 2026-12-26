import { useSession, useWords } from '@apps/dashboard/src/shell/hooks.js';
import type { Detail } from '@apps/dashboard/src/pages/requests/model.js';
import { SENDING, type Facts, type Kind } from './model.js';
import type { Decision } from './useDecision.js';

// What a decision asks before it goes: the spec's app and where to start,
// the other way to make it, the reason not to, or the note for its issue.
export function Confirm({ kind, d, f, dec }: { kind: Kind; d: Detail; f: Facts; dec: Decision }) {
  const session = useSession();
  const w = useWords()(d.repo);
  const { who, big, issue, asks } = f;
  const { sending, setOpen, apps, app, setApp, start, setStart, askSpec, approach, setApproach, reason, setReason, note, setNote, answered, send } = dec;

  if (kind === 'spec') {
    return (
      <div className="pd-dd">
        <p>
          Se analiza {issue} y el código, y se conversa en el issue mientras se escribe el spec, que ves como borrador en Archivos. Abres {w.change.the} cuando
          quieras; el pedido sigue cuando se mergea.
        </p>
        {apps.length > 1 && (
          <label className="field">
            <span>Aplicación</span>
            <select value={app} disabled={sending} onChange={(e) => setApp(e.target.value)}>
              {apps.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="field">
          <span>Por dónde empezar (opcional)</span>
          <textarea
            rows={3}
            maxLength={2000}
            autoFocus
            value={start}
            disabled={sending}
            placeholder="Por ejemplo: me preocupa que la aplicación móvil calcula el total por su cuenta"
            onChange={(e) => setStart(e.target.value)}
          />
        </label>
        <div className="acts">
          <button className="btn-s primary" disabled={sending} onClick={() => void askSpec()}>
            {sending ? SENDING.spec : 'Pedir el spec'}
          </button>
          <button className="btn-s" disabled={sending} onClick={() => setOpen(null)}>
            Volver
          </button>
        </div>
      </div>
    );
  }
  if (kind === 'redirect') {
    return (
      <div className="pd-dd">
        <label className="field">
          <span>
            Cómo hacerlo. La propuesta se rehace desde este enfoque y lo que pidió {who}, le explica qué cambia y por qué, y {who} la ve antes de que se vuelva
            a decidir.
          </span>
          <textarea
            rows={4}
            maxLength={2000}
            autoFocus
            value={approach}
            placeholder="Por ejemplo: en vez de una columna nueva, usa el dato del vendedor que ya trae cada pedido y muéstralo en el filtro que existe."
            onChange={(e) => setApproach(e.target.value)}
          />
        </label>
        <div className="acts">
          <button className="btn-s primary" disabled={sending || !approach.trim()} onClick={() => void send('redirect')}>
            {sending ? SENDING.redirect : 'Rehacer la propuesta'}
          </button>
          <button className="btn-s" disabled={sending} onClick={() => setOpen(null)}>
            Volver
          </button>
        </div>
      </div>
    );
  }
  if (kind === 'decline') {
    return (
      <div className="pd-dd">
        <label className="field">
          <span>
            Por qué no se hace. Le llega a {who} con estas palabras, en el portal y por correo.
            {big ? ` El issue ${issue} se cierra como no planeado, con este motivo en un comentario.` : ''}
          </span>
          <textarea
            rows={3}
            maxLength={2000}
            autoFocus
            value={reason}
            placeholder="Por ejemplo: esa pantalla se rehace el mes que viene y el cambio entra ahí."
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <div className="acts">
          <button className="btn-s danger-solid" disabled={sending || !reason.trim()} onClick={() => void send('decline')}>
            {sending ? SENDING.decline : 'No hacerlo'}
          </button>
          <button className="btn-s" disabled={sending} onClick={() => setOpen(null)}>
            Volver
          </button>
        </div>
      </div>
    );
  }
  const text =
    kind === 'direct' ? (
      <>
        Se delega el issue {issue}, sin un spec, y se abre {w.change.the}.
      </>
    ) : kind === 'deploy' ? (
      <>
        ronin {big ? `toma el issue ${issue} y abre` : 'abre el issue y'} {w.change.the}, <b>lo aprueba a tu nombre</b> ({session.me}) y lo mergea cuando el CI
        esté en verde. Sale en el próximo despliegue.
      </>
    ) : (
      <>
        ronin {big ? `toma el issue ${issue} y abre` : 'abre el issue y'} {w.change.the}, que se mergea cuando un dev lo apruebe y el CI esté en verde.
      </>
    );
  const told = !asks.length ? null : answered.length === asks.length ? (
    <>Con tus respuestas a «Antes de aprobar»: van en el issue y se siguen.</>
  ) : answered.length ? (
    <>
      Con tus respuestas a {answered.length} de {asks.length} puntos de «Antes de aprobar»: van en el issue y se siguen. Lo demás se hace como se propuso.
    </>
  ) : (
    <>No respondiste «Antes de aprobar»: se hace como se propuso.</>
  );
  return (
    <div className="pd-dd">
      <p>{text}</p>
      {told && <p className="pd-dd-ans">{told}</p>}
      <label className="field">
        <span>
          {big ? `Nota para el issue ${issue} (opcional): va como comentario y se sigue al hacerlo.` : 'Nota para el issue (opcional). Se sigue al hacerlo.'}
        </span>
        <textarea
          rows={3}
          maxLength={2000}
          autoFocus
          value={note}
          disabled={sending}
          placeholder="Por ejemplo: usa el mismo formato que el total de la factura."
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      <div className="acts">
        <button className="btn-s primary" disabled={sending} onClick={() => void send(kind)}>
          {sending ? SENDING[kind] : kind === 'direct' ? 'Hacerlo directo' : kind === 'deploy' ? 'Aprobar y desplegar' : 'Aprobar con revisión'}
        </button>
        <button className="btn-s" disabled={sending} onClick={() => setOpen(null)}>
          Volver
        </button>
      </div>
    </div>
  );
}
