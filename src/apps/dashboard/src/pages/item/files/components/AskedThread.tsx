import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { waiting, type PrQuestion } from '../companion.js';

// A question asked about some lines and ronin's answer (#898): where the
// lines are, or on top of the file when they're no longer in the diff.
export function AskedThread({ q, repo, headSha }: { q: PrQuestion; repo: string; headSha: string }) {
  const lines = q.from && q.to ? (q.from === q.to ? `línea ${q.to}` : `líneas ${q.from}–${q.to}`) : null;
  const old = headSha && q.headSha !== headSha;

  return (
    <div className="dc-card asked" data-question={q.id}>
      <div className="top">
        <span className="kind">Pregunta a ronin</span>
        {lines && <span>{lines}</span>}
        {old && <span className="m">· sobre el commit {q.headSha.slice(0, 7)}</span>}
      </div>
      <p className="txt">
        <b>{q.askedBy}:</b> {q.question}
      </p>
      {q.status === 'answered' && q.answer ? (
        <Md text={q.answer} repo={repo} />
      ) : waiting(q) ? (
        <p className="m tour-qwait">
          <span className="dot live" aria-hidden="true" />
          ronin está respondiendo…
        </p>
      ) : (
        <p className="bad">No se pudo responder{q.error ? `: ${q.error}` : ''}.</p>
      )}
    </div>
  );
}
