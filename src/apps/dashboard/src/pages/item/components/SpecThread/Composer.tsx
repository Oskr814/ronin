import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { type SnapshotItem, useSession, useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { queryClient } from '@apps/dashboard/src/shell/state.js';
import { ACCEPT, attachRefusal, MAX_FILES, requestSpecPr, size, specKey, type SpecSession } from '@apps/dashboard/src/lib/spec.js';
import { send } from './send.js';

// What was being written, per issue, while the person is elsewhere.
const drafts = new Map<string, string>();

// The box under the spec's conversation, with its attachments.
export function Composer({ item, session, busy }: { item: SnapshotItem; session: SpecSession; busy: boolean }) {
  const me = useSession();
  const w = useWords()(item.repo);
  const shell = useShell();
  const [text, setText] = useState(() => drafts.get(item.id) ?? '');
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  // The box grows with what's written, up to its max height in the CSS; past it, it scrolls.
  const box = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
  }, [text]);
  useEffect(() => setText(drafts.get(item.id) ?? ''), [item.id]);
  if (session.status === 'closed' || !me.can(item.repo, 'acciones')) return null;

  const empty = !text.trim() && !files.length;
  const openPr = async () => {
    try {
      await requestSpecPr(session.id);
      void queryClient.invalidateQueries({ queryKey: specKey(item.id) });
      shell.toast(`Listo: ronin revisa el spec y abre el ${w.change.one}. Si algo pide una decisión, te lo pregunta aquí.`);
    } catch (e) {
      shell.toast(`No se pudo pedir el ${w.change.one}: ${(e as Error).message}`);
    }
  };
  const submit = async () => {
    if (busy || empty) return;
    const sent = { text: text.trim(), files };
    setText('');
    setFiles([]);
    drafts.delete(item.id);
    if (!(await send(item, session, me.me, sent.text, sent.files, shell.toast))) {
      setText(sent.text);
      setFiles(sent.files);
    }
  };
  const attach = (picked: File[]) => {
    const all = [...files, ...picked];
    const refused = attachRefusal(all);
    setError(refused);
    if (!refused) setFiles(all);
  };

  return (
    <div className={`spec-composer${busy ? ' off' : ''}`}>
      <textarea
        ref={box}
        id="spec-text"
        value={text}
        placeholder={busy ? 'Puedes escribirle cuando termine de responder' : 'Escríbele a ronin sobre el spec'}
        aria-label="Mensaje para ronin sobre el spec"
        onChange={(e) => {
          setText(e.target.value);
          drafts.set(item.id, e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void submit();
          if (e.key === 'Escape') e.currentTarget.blur();
        }}
        onPaste={(e) => {
          const pasted = [...e.clipboardData.files];
          if (pasted.length) attach(pasted);
        }}
      />
      {files.length > 0 && (
        <div className="att">
          {files.map((f, i) => (
            <span key={i} className="att-f">
              <span className="n">{f.name}</span>
              <span className="z">{size(f.size)}</span>
              <button aria-label={`Quitar ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}>
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      {error && <div className="att-bad">{error}</div>}
      <div className="r">
        <button
          className="btn-s icon"
          title={`Adjuntar archivos: imágenes, PDF, texto, Markdown, CSV o JSON, hasta ${MAX_FILES} de 10 MB`}
          aria-label="Adjuntar archivos"
          disabled={busy}
          onClick={() => picker.current?.click()}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M21 11.5l-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l8.6-8.6a3.7 3.7 0 0 1 5.2 5.2l-8.6 8.6a1.8 1.8 0 0 1-2.6-2.6l7.9-7.9" />
          </svg>
        </button>
        <input
          ref={picker}
          type="file"
          multiple
          accept={ACCEPT}
          hidden
          onChange={(e) => {
            attach([...(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
        <span className="m" title="Lo ven todos los del equipo con acciones en el repositorio">
          {session.prNumber ? (
            `Lo que cambie va al ${w.change.one} ${w.change.ref(session.prNumber)} en un commit nuevo`
          ) : (
            <>
              <kbd>Ctrl</kbd> <kbd>Enter</kbd> para enviar
            </>
          )}
        </span>
        {!session.prNumber && !session.prState && session.files.length > 0 && (
          <button className="btn-s" disabled={busy} onClick={() => void openPr()}>
            Abrir el {w.change.one}
          </button>
        )}
        <button className="btn-s primary" disabled={busy || empty} onClick={() => void submit()}>
          Enviar
        </button>
      </div>
    </div>
  );
}
