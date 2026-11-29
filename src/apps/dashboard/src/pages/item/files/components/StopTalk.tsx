import type { ReactNode } from 'react';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { useWords } from '@apps/dashboard/src/shell/hooks.js';
import { KIND_NAME, type AskedQuestion, type Presentation, type Stop } from '../presentation.js';
import { Questions } from './Questions.js';

// What ronin says at a stop: in the balloon, or in the Panel's column.
// What a part's balloon can do (#479): its questions, asking one, taking one
// to the person's review, and "Me convence".
export interface PartQa {
  open: boolean;
  toggle(): void;
  asked: AskedQuestion[];
  reviewed: boolean;
  setReviewed(on: boolean): void;
  // Asking needs the actions permission; commenting, a presentation of the PR's head.
  canAsk: boolean;
  canComment: string | null;
  ask(question: string): Promise<boolean>;
  comment(question: string, answer: string): Promise<void>;
}

export function StopTalk({
  p,
  stops,
  at,
  repo,
  balloon,
  prev,
  next,
  qa,
}: {
  p: Presentation;
  stops: Stop[];
  at: number;
  repo: string;
  balloon: boolean;
  prev(): void;
  next(): void;
  qa?: PartQa;
}) {
  const w = useWords()(repo);
  const s = stops[at];
  const file = s.file >= 0 ? p.files[s.file] : null;
  const part = file && s.part >= 0 ? file.parts[s.part] : null;
  const kind = part?.kind ? KIND_NAME[part.kind] : part ? 'Parte' : file ? 'El archivo' : 'Resumen';
  const title = part ? part.name : file ? file.path.split('/').pop() : `De qué se trata este ${w.change.one}`;
  const where = part ? `${file!.path.split('/').pop()}:${part.from}${part.to !== part.from ? `–${part.to}` : ''}${part.old ? ' (antes)' : ''}` : file?.path;
  const body: ReactNode = part ? (
    <Md text={part.text} repo={repo} />
  ) : file ? (
    file.summary ? (
      <Md text={file.summary} repo={repo} />
    ) : (
      <p className="m">ronin no resumió este archivo.</p>
    )
  ) : (
    p.summary.map((x, i) => <Md key={i} text={x} repo={repo} />)
  );
  const count = file
    ? `${s.part + 2}/${file.parts.length + 1} · archivo ${s.file + 1}/${p.files.length}`
    : `${p.files.length} ${p.files.length === 1 ? 'archivo' : 'archivos'}`;
  const last = at === stops.length - 1;
  return (
    <>
      {balloon && (
        <span className="seal tour-speaker" aria-hidden="true">
          浪人
        </span>
      )}
      <div className="tour-meta">
        <span className={`tour-kind${part?.kind ? ` k-${part.kind}` : ''}`}>{kind}</span>
        <span className="tour-count">{count}</span>
      </div>
      <h3 className={part && !part.kind ? 'small' : ''}>{title}</h3>
      {where && <div className="tour-where mono">{where}</div>}
      <div className="tour-body">{body}</div>
      {part && qa && (
        <div className="tour-acts">
          <button className="tour-qt" aria-expanded={qa.open} onClick={qa.toggle}>
            {qa.open ? 'Ocultar preguntas' : 'Preguntar'}
            {!qa.open && (part.questions?.length ?? 0) + qa.asked.length > 0 && <span className="rn">{(part.questions?.length ?? 0) + qa.asked.length}</span>}
          </button>
          <button
            className={`tour-ok${qa.reviewed ? ' on' : ''}`}
            aria-pressed={qa.reviewed}
            title="Marcar la parte como revisada: solo la ves tú"
            onClick={() => qa.setReviewed(!qa.reviewed)}
          >
            {qa.reviewed ? '✓ Me convence' : 'Me convence'}
          </button>
        </div>
      )}
      {part && qa?.open && <Questions key={at} suggested={part.questions ?? []} qa={qa} repo={repo} />}
      <div className="tour-nav">
        <button className="btn-s" disabled={at === 0} onClick={prev} aria-label="Anterior">
          ←
        </button>
        <button className="btn-s primary" onClick={next} aria-label={last ? 'Terminar' : 'Siguiente'}>
          {last ? 'Terminar' : '→'}
        </button>
        <span className="m tour-keys">
          <kbd>←</kbd> <kbd>→</kbd> · <kbd>Esc</kbd>
        </span>
      </div>
    </>
  );
}
