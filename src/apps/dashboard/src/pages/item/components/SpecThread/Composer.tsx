import { useEffect, useState } from 'react';
import { type SnapshotItem, useSession, useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { queryClient } from '@apps/dashboard/src/shell/state.js';
import { ACCEPT, attachRefusal, interruptSpec, MAX_FILES, requestSpecPr, specKey, type SpecSession } from '@apps/dashboard/src/lib/spec.js';
import { Composer as Chat } from '@ui/components/conversation/Composer.js';
import { fileSize } from '@ui/components/conversation/types.js';
import { send } from './send.js';

// What was being written, per issue, while the person is elsewhere.
const drafts = new Map<string, string>();

// The box under the spec's conversation, with its attachments: the
// conversation's chat box (#841). It writes also while ronin answers: the
// message reaches that answer, and Detener stops it (#931). It waits only
// while the pull request is being opened (`held`).
export function Composer({
  item,
  session,
  answering,
  working,
  held,
}: {
  item: SnapshotItem;
  session: SpecSession;
  answering: boolean;
  working: boolean;
  held: boolean;
}) {
  const me = useSession();
  const w = useWords()(item.repo);
  const shell = useShell();
  const [text, setText] = useState(() => drafts.get(item.id) ?? '');
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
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
  const stop = async () => {
    try {
      await interruptSpec(session.id);
    } catch (e) {
      shell.toast(`No se pudo detener la respuesta: ${(e as Error).message}`);
    }
  };
  const submit = async () => {
    if (held || empty) return;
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
    <Chat
      id="spec-text"
      text={text}
      onText={(value) => {
        setText(value);
        drafts.set(item.id, value);
      }}
      onSend={() => void submit()}
      sendKey="ctrl-enter"
      placeholder={
        held
          ? `Puedes escribirle cuando abra el ${w.change.one}`
          : answering
            ? 'Escríbele a ronin: lo lee mientras responde'
            : 'Escríbele a ronin sobre el spec'
      }
      label="Mensaje para ronin sobre el spec"
      disabled={held}
      canSend={!empty}
      onFiles={attach}
      accept={ACCEPT}
      attachLabel={`Adjuntar archivos: imágenes, PDF, texto, Markdown, CSV o JSON, hasta ${MAX_FILES} de 10 MB`}
      files={
        files.length > 0 && (
          <div className="att">
            {files.map((f, i) => (
              <span key={i} className="att-f">
                <span className="n">{f.name}</span>
                <span className="z">{fileSize(f.size)}</span>
                <button aria-label={`Quitar ${f.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}>
                  ×
                </button>
              </span>
            ))}
          </div>
        )
      }
      error={error}
      hint={
        <span title="Lo ven todos los del equipo con acciones en el repositorio">
          {session.prNumber ? (
            `Lo que cambie va al ${w.change.one} ${w.change.ref(session.prNumber)} en un commit nuevo`
          ) : (
            <>
              <kbd>Ctrl</kbd> <kbd>Enter</kbd> para enviar
            </>
          )}
        </span>
      }
      actions={
        working ? (
          <button className="btn-s" title="Detiene esta respuesta: lo que lleva escrito queda, y el spec sigue" onClick={() => void stop()}>
            Detener
          </button>
        ) : (
          !session.prNumber &&
          !session.prState &&
          session.files.length > 0 && (
            <button className="btn-s" disabled={answering} onClick={() => void openPr()}>
              Abrir el {w.change.one}
            </button>
          )
        )
      }
    />
  );
}
