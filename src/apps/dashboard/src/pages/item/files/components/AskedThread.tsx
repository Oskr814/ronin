import { useContext, useState } from 'react';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { useSession } from '@apps/dashboard/src/shell/hooks.js';
import { useExpanded } from '@apps/dashboard/src/pages/item/Doc.js';
import { AskContext, waiting, type PrQuestion } from '../companion.js';
import { changeGoing, usePrChanges } from '../changes.js';
import { ThreadMsg } from './ThreadMsg.js';

// A question asked about some lines and ronin's answer (#898), as a thread
// like a review's: under the lines, or on top of the file when they're no
// longer in the diff. Responder… goes on in it, and ronin gets what was
// said before. When what's written asks for a change, ronin says what it
// would change and offers it, refined as the thread goes on: ronin makes it
// when the person agrees in a reply, or on a click on the last one offered
// (an earlier offer is behind what was said since), and the thread follows it.
// Resolved, as a review's thread, it starts folded; a long one shows its
// first question and the last turns, and the ones between on a click.
const RECENT = 2;
// What the API takes: MAX_PR_QUESTION in domains/review.
const MAX_QUESTION = 4000;

export function AskedThread({ item, q, replies = [], repo, headSha }: { item: string; q: PrQuestion; replies?: PrQuestion[]; repo: string; headSha: string }) {
  const asking = useContext(AskContext);
  const me = useSession().me;
  const changes = usePrChanges(item, true).data;
  const [box, setBox] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  const [sending, setSending] = useState(false);
  const [all, setAll] = useState(false);
  const [expanded, setExpanded] = useExpanded();
  const key = `q:${q.id}`;
  const resolved = Boolean(q.resolvedBy);
  const open = resolved ? expanded.has(key) : !expanded.has(key);
  const turns = [q, ...replies];
  const madeOf = (t: PrQuestion) => changes?.changes.find((c) => c.questionId === t.id);
  // One at a time: the next once ronin has answered, or made the change.
  const busy = turns.some((t) => waiting(t) || Boolean(madeOf(t) && changeGoing(madeOf(t)!)));
  const lines = q.from && q.to ? (q.from === q.to ? `línea ${q.to}` : `líneas ${q.from}–${q.to}`) : 'el archivo';
  const old = headSha && q.headSha !== headSha;
  const held = changes?.owner && changes.owner !== me ? changes.owner : null;
  const messages = (t: PrQuestion) => 2 + (madeOf(t) ? 1 : 0);
  const count = turns.reduce((n, t) => n + messages(t), 0);
  // The first question, for what it's about, and the last turns.
  const hidden = all || turns.length <= RECENT + 2 ? [] : turns.slice(1, -RECENT);
  const shown = hidden.length ? [turns[0]!, ...turns.slice(-RECENT)] : turns;
  const last = turns[turns.length - 1]!;

  const send = async (question: string) => {
    if (!asking || !question.trim() || sending) return;

    setSending(true);
    const sent = await asking.reply(q.id, question.trim());
    setSending(false);
    if (sent) {
      setBox(null);
      setPreview(false);
    }
  };
  const make = async (t: PrQuestion) => {
    if (!asking || sending) return;

    setSending(true);
    await asking.make(t.id);
    setSending(false);
  };
  // For everyone, and with no way back: asked first.
  const remove = async () => {
    if (!asking || sending || !confirm('¿Borrar esta conversación con ronin? Se borra para todos, con sus respuestas.')) return;

    setSending(true);
    const gone = await asking.remove(q.id);
    if (!gone) setSending(false);
  };
  const resolve = async () => {
    if (!asking || sending) return;

    setSending(true);
    // What's kept is the change from the default, which this flips: back to
    // the new one (resolved, folded; open again, open).
    if (await asking.resolve(q.id, !resolved)) setExpanded(key, false);
    setSending(false);
  };

  return (
    <details
      className="dthread asked"
      open={open || box !== null}
      data-question={q.id}
      onToggle={(e) => {
        // Open unless resolved; what's kept is the change from it.
        setExpanded(key, e.currentTarget.open === resolved);
      }}
    >
      <summary>
        <span>Pregunta a ronin, {lines}</span>
        {resolved && <span className="chip ok">resuelto</span>}
        {old && <span className="chip idle">sobre el commit {q.headSha.slice(0, 7)}</span>}
        {turns.length > 1 && <span className="n">{count} mensajes</span>}
      </summary>
      {shown.map((t, i) => {
        const made = madeOf(t);

        return (
          <div key={t.id} className="turn" data-question={t.id}>
            {i === 1 && hidden.length > 0 && (
              <button type="button" className="tmore" onClick={() => setAll(true)}>
                Mostrar {hidden.reduce((n, h) => n + messages(h), 0)} mensajes anteriores
              </button>
            )}
            <ThreadMsg login={t.askedBy} at={t.askedAt}>
              <div className="md">
                <p>{t.question}</p>
              </div>
            </ThreadMsg>
            {waiting(t) ? (
              <ThreadMsg login={null} busy="respondiendo…" />
            ) : t.status === 'answered' && t.answer ? (
              <ThreadMsg login={null}>
                <Md text={t.answer} repo={repo} />
                {t.proposedChange &&
                  t === last &&
                  !made &&
                  asking &&
                  (held ? (
                    <p className="m">{held} tiene cambios sin enviar: hasta que los envíe o los descarte, solo esa persona pide cambios.</p>
                  ) : (
                    <div className="tacts">
                      <button type="button" className="btn-s primary" disabled={sending || busy} onClick={() => void make(t)}>
                        Hacer el cambio
                      </button>
                    </div>
                  ))}
              </ThreadMsg>
            ) : (
              <ThreadMsg login={null}>
                <p className="bad">No se pudo responder{t.error ? `: ${t.error}` : ''}.</p>
              </ThreadMsg>
            )}
            {made &&
              (changeGoing(made) ? (
                <ThreadMsg login={null} busy={made.status === 'pending' ? 'en cola…' : 'haciendo el cambio…'} />
              ) : (
                <ThreadMsg login={null}>
                  {made.status === 'failed' ? (
                    <p className="bad">No se pudo hacer el cambio{made.error ? `: ${made.error}` : ''}.</p>
                  ) : made.commitSha ? (
                    <p>
                      Hecho, sin enviar: <span className="mono">{made.commitSha.slice(0, 7)}</span>
                      {made.subject ? ` «${made.subject}»` : ''}. Ya está en la preview; se envía desde <i>ronin</i>, arriba.
                    </p>
                  ) : (
                    made.reply && <Md text={made.reply} repo={repo} />
                  )}
                </ThreadMsg>
              ))}
          </div>
        );
      })}
      {asking &&
        !busy &&
        (box === null ? (
          <div className="tfoot">
            <button type="button" className="treply" onClick={() => setBox('')}>
              Responder…
            </button>
            {last.status === 'failed' && (
              <button type="button" className="btn-s" disabled={sending} onClick={() => void send(last.question)}>
                Volver a preguntar
              </button>
            )}
            <button type="button" className="btn-s" disabled={sending} onClick={() => void resolve()}>
              {resolved ? 'Reabrir' : 'Resolver conversación'}
            </button>
            <button type="button" className="btn-s" disabled={sending} onClick={() => void remove()}>
              Borrar conversación
            </button>
          </div>
        ) : (
          // The same box as a reply in a review's thread.
          <div className="dcomp">
            <div className="dct">
              <button type="button" className="dtb" aria-selected={!preview} onClick={() => setPreview(false)}>
                Escribir
              </button>
              <button type="button" className="dtb" aria-selected={preview} onClick={() => setPreview(true)}>
                Vista previa
              </button>
            </div>
            {preview ? (
              <div className="dpv md">{box.trim() ? <Md text={box} repo={repo} /> : <p className="m">Nada que mostrar.</p>}</div>
            ) : (
              <textarea
                autoFocus
                rows={4}
                value={box}
                maxLength={MAX_QUESTION}
                aria-label="Respuesta a ronin"
                placeholder="Respuesta a ronin. Ctrl+Enter la envía."
                disabled={sending}
                onChange={(e) => setBox(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    void send(box);
                  }
                  if (e.key === 'Escape') setBox(null);
                }}
              />
            )}
            <div className="dfoot">
              <button type="button" className="btn-s" disabled={sending} onClick={() => setBox(null)}>
                Cancelar
              </button>
              <button type="button" className="btn-s primary" disabled={sending || !box.trim()} onClick={() => void send(box)}>
                Responder
              </button>
            </div>
          </div>
        ))}
    </details>
  );
}
