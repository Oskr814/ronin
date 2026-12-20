import { useRef, useState } from 'react';
import { retryPreview, type ChatPreviewFailure } from '@apps/dashboard/src/lib/chat/preview.js';

import { changeVars, hasDraft } from '@apps/dashboard/src/lib/preview-vars.js';
import { draftOf, NamedVars, type NamedValues } from '../vars/NamedVars.js';
import { VARS_HELP } from '../vars/VarsEditor.js';

// A preview that didn't come up (#1082): no card, ronin says it. What
// failed in bold and red, and why; under it, the log folded as the steps
// are, which opens at its end; and Volver a intentar on its own, once.

const UPDATE = 'La preview no se pudo actualizar y quedó abajo: ';

export function FailedText({ text, preview }: { text: string; preview: ChatPreviewFailure }) {
  const update = text.startsWith(UPDATE);

  return (
    <div className="md">
      <p>
        La preview <b className="blk">{update ? 'no se pudo actualizar' : 'no levantó'}</b>
        {update ? ' y quedó abajo' : ''}: {preview.why}
      </p>
    </div>
  );
}

export function PreviewFailed({ preview, item, conversation, n }: { preview: ChatPreviewFailure; item: string | null; conversation: string; n: number }) {
  const log = useRef<HTMLPreElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [values, setValues] = useState<NamedValues>({});
  // The variables the app says it lacks (#1162), to give them here and try again.
  const missing = preview.retriedBy ? [] : (preview.missing ?? []);
  const given = draftOf(missing, values);

  const retry = async () => {
    setBusy(true);
    setError(null);
    try {
      if (hasDraft(given)) {
        await changeVars(preview.item, given, { restart: false });
        setValues({});
      }
      await retryPreview(item, conversation, n);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {preview.log.length > 0 && (
        <details
          className="cv-steps pvlog"
          onToggle={(e) => {
            if (e.currentTarget.open && log.current) log.current.scrollTop = log.current.scrollHeight;
          }}
        >
          <summary>El log de la preview · {preview.log.length === 1 ? '1 línea' : `${preview.log.length} líneas`}</summary>
          <pre className="logt" ref={log}>
            {preview.log.join('\n')}
          </pre>
        </details>
      )}
      {missing.length > 0 && (
        <div className="pvvars">
          <p className="vars-help">Para volver a intentar, se pueden definir aquí las variables que faltan. {VARS_HELP}</p>
          <NamedVars names={missing} values={values} onChange={setValues} disabled={busy} />
        </div>
      )}
      <div className="pvacts">
        {preview.retriedBy ? (
          <span className="tot">Reintentada</span>
        ) : (
          <button type="button" className="btn-s" disabled={busy} onClick={() => void retry()}>
            {busy ? 'Volviendo a intentar…' : hasDraft(given) ? 'Guardar y volver a intentar' : 'Volver a intentar'}
          </button>
        )}
      </div>
      {error && (
        <p className="tot crit" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
