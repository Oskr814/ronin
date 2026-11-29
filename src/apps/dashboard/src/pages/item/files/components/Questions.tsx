import { useState } from 'react';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import type { PartQa } from './StopTalk.js';

// A part's questions: the ones ronin suggested with their answers, the ones
// people asked and how ronin answered, and a box to ask one.
export function Questions({ suggested, qa, repo }: { suggested: Array<{ question: string; answer: string }>; qa: PartQa; repo: string }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const comment = async (id: string, question: string, answer: string) => {
    setBusy(id);
    try {
      await qa.comment(question, answer);
    } finally {
      setBusy(null);
    }
  };
  const send = async () => {
    if (!text.trim() || busy) return;
    setBusy('ask');
    try {
      if (await qa.ask(text.trim())) setText('');
    } finally {
      setBusy(null);
    }
  };
  const toReview = (id: string, question: string, answer: string) => (
    <button
      className="tour-cm"
      disabled={Boolean(qa.canComment) || busy === id}
      title={qa.canComment ?? 'Suma la pregunta y la respuesta a tu revisión, en estas líneas'}
      onClick={() => void comment(id, question, answer)}
    >
      {busy === id ? 'Sumando…' : 'Comentar en estas líneas'}
    </button>
  );
  return (
    <div className="tour-qs">
      <div className="tour-ql">
        {suggested.map((x, i) => (
          <details key={`s${i}`} className="tour-q">
            <summary>{x.question}</summary>
            <Md text={x.answer} repo={repo} />
            {toReview(`s${i}`, x.question, x.answer)}
          </details>
        ))}
        {qa.asked.map((x) => (
          <div key={x.id} className="tour-q asked">
            <p className="tour-qq">
              <b>{x.askedBy}:</b> {x.question}
            </p>
            {x.status === 'answered' && x.answer ? (
              <>
                <Md text={x.answer} repo={repo} />
                {toReview(x.id, x.question, x.answer)}
              </>
            ) : x.status === 'pending' ? (
              <p className="m tour-qwait">
                <span className="dot live" aria-hidden="true" />
                ronin está respondiendo…
              </p>
            ) : (
              <p className="bad">No se pudo responder{x.error ? `: ${x.error}` : ''}.</p>
            )}
          </div>
        ))}
      </div>
      {qa.canAsk ? (
        <form
          className="tour-ask"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <input
            aria-label="Tu pregunta sobre esta parte"
            placeholder="Pregúntale algo a ronin sobre estas líneas…"
            value={text}
            maxLength={1000}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => e.stopPropagation()}
          />
          <button className="btn-s" type="submit" disabled={!text.trim() || busy === 'ask'}>
            {busy === 'ask' ? 'Preguntando…' : 'Preguntar'}
          </button>
        </form>
      ) : (
        <p className="m tour-noask">Preguntar necesita el permiso de acciones en el repositorio.</p>
      )}
    </div>
  );
}
