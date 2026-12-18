import { useState } from 'react';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { addChatRef } from '@apps/dashboard/src/lib/chat/refs.js';
import { canDo } from '@apps/dashboard/src/shell/state.js';
import { useExpanded } from '@apps/dashboard/src/pages/item/Doc.js';
import type { PrQuestion } from '../companion.js';
import { usePrChanges } from '../changes.js';
import { ThreadMsg } from './ThreadMsg.js';

// A question asked of ronin about some lines and its answer (#898), from
// before the chat took those questions (#959): read as it was, as a
// review's thread, under the lines or on top of the file when they're no
// longer in the diff, with the change made from it. Nothing more is asked
// in it: «Seguir en el chat» adds its lines to the chat. Resolved, it
// starts folded; a long one shows its first question and the last turns,
// and the ones between on a click.
const RECENT = 2;

export function AskedThread({ item, q, replies = [], repo, headSha }: { item: string; q: PrQuestion; replies?: PrQuestion[]; repo: string; headSha: string }) {
  const changes = usePrChanges(item, true).data;
  const [all, setAll] = useState(false);
  const [expanded, setExpanded] = useExpanded();
  const key = `q:${q.id}`;
  const resolved = Boolean(q.resolvedBy);
  const open = resolved ? expanded.has(key) : !expanded.has(key);
  const turns = [q, ...replies];
  const madeOf = (t: PrQuestion) => changes?.changes.find((c) => c.questionId === t.id);
  const lines = q.from && q.to ? (q.from === q.to ? `línea ${q.to}` : `líneas ${q.from}–${q.to}`) : 'el archivo';
  const old = headSha && q.headSha !== headSha;
  const messages = (t: PrQuestion) => (t.answer ? 2 : 1) + (madeOf(t) ? 1 : 0);
  const count = turns.reduce((n, t) => n + messages(t), 0);
  // The first question, for what it's about, and the last turns.
  const hidden = all || turns.length <= RECENT + 2 ? [] : turns.slice(1, -RECENT);
  const shown = hidden.length ? [turns[0]!, ...turns.slice(-RECENT)] : turns;
  const chat = q.from && q.to && canDo(repo, 'acciones') ? { from: q.from, to: q.to } : null;

  return (
    <details
      className="dthread asked"
      open={open}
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
            {t.status === 'answered' && t.answer ? (
              <ThreadMsg login={null}>
                <Md text={t.answer} repo={repo} />
              </ThreadMsg>
            ) : (
              <ThreadMsg login={null}>
                <p className="m">Sin respuesta{t.error ? `: ${t.error}` : ''}.</p>
              </ThreadMsg>
            )}
            {made && (
              <ThreadMsg login={null}>
                {made.status === 'failed' ? (
                  <p className="bad">No se pudo hacer el cambio{made.error ? `: ${made.error}` : ''}.</p>
                ) : made.commitSha ? (
                  <p>
                    Cambio <span className="mono">{made.commitSha.slice(0, 7)}</span>
                    {made.subject ? ` «${made.subject}»` : ''}.
                  </p>
                ) : (
                  made.reply && <Md text={made.reply} repo={repo} />
                )}
              </ThreadMsg>
            )}
          </div>
        );
      })}
      {chat && (
        <div className="tfoot">
          <button
            type="button"
            className="btn-s"
            onClick={() => addChatRef(item, { kind: 'code', path: q.path, from: chat.from, to: chat.to, sha: headSha || q.headSha })}
          >
            Seguir en el chat
          </button>
        </div>
      )}
    </details>
  );
}
