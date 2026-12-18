import { useRef, useState } from 'react';
import { retryPreview, type ChatPreviewFailure } from '@apps/dashboard/src/lib/chat/preview.js';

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

  const retry = async () => {
    setBusy(true);
    setError(null);
    try {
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
      <div className="pvacts">
        {preview.retriedBy ? (
          <span className="tot">Reintentada</span>
        ) : (
          <button type="button" className="btn-s" disabled={busy} onClick={() => void retry()}>
            {busy ? 'Volviendo a intentar…' : 'Volver a intentar'}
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
