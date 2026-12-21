import { useMarkdown, useSession } from '@apps/dashboard/src/shell/hooks.js';
import { canDo } from '@apps/dashboard/src/shell/state.js';
import { addChatRef } from '@apps/dashboard/src/lib/chat/refs.js';
import { isTouch } from '@apps/dashboard/src/lib/format.js';
import type { PrFile } from '../diff.js';
import type { FilesCtx } from '../types.js';
import { filesCaps } from '../model.js';

// Writing a comment: on a line or a range, on the file, a reply, or editing a pending one.
export function Composer({ ctx, file }: { ctx: FilesCtx; file: PrFile | null }) {
  const session = useSession();
  const markdown = useMarkdown();
  const c = ctx.comp!;
  // Without a pending review in the integration (#970), a comment goes out at once.
  const canReview = filesCaps(ctx.item.repo).review;
  const where =
    c.reply || c.edit
      ? ''
      : c.subject === 'file'
        ? 'el archivo entero'
        : c.startLine
          ? `líneas ${c.startLine}–${c.line}${c.side === 'LEFT' ? ' (versión anterior)' : ''}`
          : `línea ${c.line}${c.side === 'LEFT' ? ' (versión anterior)' : ''}`;
  const canSuggest = !c.reply && !c.edit && c.subject === 'line' && c.side === 'RIGHT' && file;
  // The lines chosen, to the chat instead (#1080): Ctrl L.
  const toChat =
    canSuggest && c.line && canDo(ctx.item.repo, 'acciones')
      ? () => {
          addChatRef(ctx.item.id, { kind: 'code', path: file.path, from: c.startLine ?? c.line!, to: c.line!, sha: ctx.data.headSha });
          ctx.setComp(null);
        }
      : null;
  const send = (m: 'now' | 'review' | 'edit', label: string, primary: boolean) => (
    <button className={`btn-s${primary ? ' primary' : ''}`} disabled={Boolean(c.sending)} onClick={() => void ctx.send(m)}>
      {c.sending === m ? 'Enviando…' : label}
    </button>
  );
  // As in GitHub: once a review is started, what's written goes into it.
  // A new comment can also be a change asked of ronin right there (#491).
  const ask = !c.reply && !c.edit && ctx.askRonin && (
    <button
      className="btn-s"
      title="ronin lo cambia en estas líneas y responde en Corridas. No se comenta nada en GitHub."
      disabled={Boolean(c.sending)}
      onClick={() => void ctx.askRonin!()}
    >
      {c.sending === 'ronin' ? 'Pidiendo…' : 'Pedírselo a ronin'}
    </button>
  );
  const buttons = c.edit ? (
    send('edit', 'Guardar', true)
  ) : ctx.review ? (
    <>
      {ask}
      {send('review', 'Sumar a la revisión', true)}
    </>
  ) : canReview ? (
    <>
      {ask}
      {send('now', c.reply ? 'Responder ya' : 'Comentar ya', false)}
      {send('review', 'Empezar una revisión', true)}
    </>
  ) : (
    <>
      {ask}
      {send('now', c.reply ? 'Responder' : 'Comentar', true)}
    </>
  );
  return (
    <div className="dcomp">
      <div className="dct">
        <button
          className="dtb"
          aria-selected={!c.preview}
          onClick={() => {
            ctx.setComp({ ...c, preview: false });
            ctx.focus();
          }}
        >
          Escribir
        </button>
        <button className="dtb" aria-selected={Boolean(c.preview)} onClick={() => ctx.setComp({ ...c, preview: true })}>
          Vista previa
        </button>
        {canSuggest && (
          <button className="dtool" title="Proponer el código que va en esas líneas" onClick={ctx.suggest}>
            ± Sugerir cambio
          </button>
        )}
        {toChat && (
          <button className="dtool" title="Sumar estas líneas a la conversación con ronin" onClick={toChat}>
            + A la conversación <kbd>Ctrl L</kbd>
          </button>
        )}
        <span className="where">{where}</span>
      </div>
      {c.preview ? (
        <div
          className="dpv md"
          dangerouslySetInnerHTML={{ __html: c.text.trim() ? markdown.html(c.text, ctx.item.repo) : '<p class="m">Nada para mostrar.</p>' }}
        />
      ) : (
        <textarea
          id="fcbox"
          ref={ctx.box}
          rows={4}
          placeholder={`${c.reply ? 'Respuesta' : 'Comentario'} como ${session.me}.${isTouch() ? '' : ` Ctrl+Enter ${c.edit ? 'lo guarda' : ctx.review ? 'lo suma a tu revisión' : canReview ? 'empieza una revisión' : 'lo envía'}.`}`}
          value={c.text}
          onChange={(e) => ctx.setComp({ ...c, text: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void ctx.send();
            if (toChat && e.key.toLowerCase() === 'l' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              toChat();
            }
            if (e.key === 'Escape') {
              e.stopPropagation();
              ctx.setComp(null);
            }
          }}
        />
      )}
      <div className="dfoot">
        {c.error && <span className="bad">{c.error}</span>}
        <button className="btn-s" onClick={() => ctx.setComp(null)}>
          Cancelar
        </button>
        {buttons}
      </div>
    </div>
  );
}
