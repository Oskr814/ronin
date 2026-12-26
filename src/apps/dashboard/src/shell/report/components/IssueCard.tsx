import { useLayoutEffect, useRef } from 'react';
import { Card } from '@ui/components/conversation/Card.js';
import { S } from '@apps/dashboard/src/shell/state/store.js';
import { cancelReport, editDraft, sendIssue } from '../flow.js';
import { changing, privateIn, type Draft, type Report } from '../state.js';

// The issue before it's sent, with the fields of the repository's own form:
// each one can be corrected, and what the installation adds is said.
export function IssueCard({ r }: { r: Report }) {
  const waits = r.busy || changing(r);
  const empty = !r.draft.title.trim() || !r.draft.what.trim() || !r.draft.steps.trim();
  const said = privateIn(Object.values(r.draft).join('\n'), S.snap?.repos ?? []);
  const byAccount = Boolean(r.place?.account) && !r.refused;

  return (
    <Card
      title="Issue nuevo"
      actions={
        <>
          <button type="button" className="btn-s primary" disabled={waits || empty} onClick={() => void sendIssue(r)}>
            {r.busy ? 'Enviando…' : byAccount ? 'Enviar issue' : 'Abrir GitHub'}
          </button>
          <button type="button" className="btn-s" disabled={waits} onClick={() => cancelReport(r)}>
            Cancelar
          </button>
        </>
      }
    >
      <label className="rep-field">
        <span>Título</span>
        <input value={r.draft.title} maxLength={256} disabled={waits} onChange={(e) => editDraft(r, { title: e.target.value })} />
      </label>
      <Field r={r} name="what" label="Qué pasa" disabled={waits} />
      <Field r={r} name="steps" label="Cómo se reproduce" disabled={waits} />
      {r.byAgent && <Field r={r} name="cause" label="Causa probable, sin confirmar (opcional)" disabled={waits} />}
      <Field r={r} name="logs" label="Logs (opcional)" placeholder="Las líneas que importan, sin datos privados" disabled={waits} />
      {r.place && (
        <p className="rep-note">
          Instalación: {r.place.install}
          <br />
          Versión: {r.place.version}
        </p>
      )}
      {said.length > 0 && (
        <p className="cv-warn" role="status">
          El issue es público y nombra <b>{said.join(', ')}</b>.
        </p>
      )}
      {r.refused && (
        <p className="cv-warn" role="status">
          GitHub no deja crear el issue con la cuenta conectada en <b>Mis cuentas</b>. Se puede terminar en GitHub, con todo ya escrito.
        </p>
      )}
      {r.error && (
        <p className="ctx-err" role="alert">
          {r.error}
        </p>
      )}
    </Card>
  );
}

function Field({ r, name, label, placeholder, disabled }: { r: Report; name: keyof Draft; label: string; placeholder?: string; disabled: boolean }) {
  const box = useRef<HTMLTextAreaElement>(null);
  const value = r.draft[name];
  // As tall as what it says, also where CSS can't do it.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [value]);

  return (
    <label className="rep-field">
      <span>{label}</span>
      <textarea ref={box} rows={1} value={value} placeholder={placeholder} disabled={disabled} onChange={(e) => editDraft(r, { [name]: e.target.value })} />
    </label>
  );
}
