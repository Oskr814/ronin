import { useState } from 'react';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { useWords } from '@apps/dashboard/src/shell/hooks.js';
import type { PrQuestion } from '../companion.js';
import { CATEGORY_NAME, KIND_NAME, grouped, whereOf, type PresentationRow, type PresentedFile, type Suggested } from '../presentation.js';

interface Props {
  repo: string;
  row: PresentationRow;
  // It's of an earlier head than the one shown.
  stale: boolean;
  // Presenting again needs the actions permission; asking, a PR the companion takes questions on.
  canPresent: boolean;
  canAsk: boolean;
  asked: PrQuestion[];
  go(path: string): void;
  // A suggested question, to the companion; true once it went.
  ask(q: Suggested): Promise<boolean>;
  redo(): void;
  close(): void;
}

// A title or a question: one line, with its `code` as code and nothing else of Markdown.
function Ticks({ text }: { text: string }) {
  return (
    <>
      {text.split(/`([^`]+)`/).map((piece, i) =>
        i % 2 ? (
          <code key={i} className="mono">
            {piece}
          </code>
        ) : (
          piece
        ),
      )}
    </>
  );
}

// The light presentation (#898, part 3), above the diffs: what the PR is
// about, its files by category with the trivial ones folded, what deserves
// a look (folded too), and questions to send to its companion.
export function PresentationCard({ repo, row, stale, canPresent, canAsk, asked, go, ask, redo, close }: Props) {
  const w = useWords()(repo);
  const [sending, setSending] = useState<number | null>(null);
  const p = row.data!;
  const { groups, trivial } = grouped(p.files);
  const wasAsked = (q: Suggested) => asked.some((a) => a.path === q.path && a.question === q.question);
  const send = async (i: number, q: Suggested) => {
    setSending(i);
    try {
      if (await ask(q)) go(q.path);
    } finally {
      setSending(null);
    }
  };
  const fileRow = (f: PresentedFile) => (
    <li key={f.path}>
      <button className="pres-file" title={f.path} onClick={() => go(f.path)}>
        <bdi className="mono">{f.path.split('/').pop()}</bdi>
        <span className="addel">
          <span className="a">+{f.additions}</span> <span className="d">−{f.deletions}</span>
        </span>
      </button>
      {f.summary && <Md text={f.summary} repo={repo} />}
    </li>
  );

  return (
    <section className="pres" aria-label="Presentación">
      <header>
        <span className="seal" aria-hidden="true">
          浪人
        </span>
        <h2>De qué se trata</h2>
        <span className={`pres-src src-${row.source ?? 'reading'}`}>{row.source === 'run' ? 'desde la sesión que lo escribió' : 'una lectura de ronin'}</span>
        {row.finishedAt && <span className="m">{when(row.finishedAt)}</span>}
        <button className="btn-s pres-x" onClick={close} aria-label="Ocultar la presentación">
          Ocultar
        </button>
      </header>
      {stale && (
        <p className="pres-stale">
          Es de <b className="mono">{row.headSha.slice(0, 7)}</b>: {w.change.the} tiene commits nuevos.
          {canPresent && (
            <button className="btn-s" onClick={redo}>
              Volver a presentar
            </button>
          )}
        </p>
      )}
      <div className="pres-sum">
        {p.summary.map((s, i) => (
          <Md key={i} text={s} repo={repo} />
        ))}
      </div>
      {groups.map((g) => (
        <div key={g.category} className="pres-group">
          <h3>{CATEGORY_NAME[g.category]}</h3>
          <ul>{g.files.map(fileRow)}</ul>
        </div>
      ))}
      {trivial.length > 0 && (
        <details className="pres-group pres-fold">
          <summary>
            Cambios menores <span className="rn">{trivial.length}</span>
            <span className="m"> · imports o menos de 4 líneas</span>
          </summary>
          <ul>{trivial.map(fileRow)}</ul>
        </details>
      )}
      {p.findings.length > 0 && (
        <details className="pres-fold pres-findings">
          <summary>
            Lo que merece atención <span className="rn">{p.findings.length}</span>
          </summary>
          <ul>
            {p.findings.map((f, i) => (
              <li key={i} className={`k-${f.kind}`}>
                <div className="pres-fhead">
                  <span className="pres-kind">{KIND_NAME[f.kind]}</span>
                  <b>
                    <Ticks text={f.title} />
                  </b>
                  <button className="pres-where mono" title={f.path} onClick={() => go(f.path)}>
                    {whereOf(f)}
                  </button>
                </div>
                <Md text={f.text} repo={repo} />
              </li>
            ))}
          </ul>
        </details>
      )}
      {p.questions.length > 0 && (
        <div className="pres-qs">
          <h3>Preguntas para ronin</h3>
          <ul>
            {p.questions.map((q, i) => {
              const done = wasAsked(q);

              return (
                <li key={i}>
                  <span className="pres-q">
                    <Ticks text={q.question} />
                  </span>
                  <span className="pres-where mono">{whereOf(q)}</span>
                  <button
                    className="btn-s"
                    disabled={!canAsk || done || sending === i}
                    title={
                      canAsk
                        ? 'ronin responde en esas líneas del archivo'
                        : `Se pregunta en ${w.change.a} abierto que no sea borrador, con el permiso de acciones`
                    }
                    onClick={() => void send(i, q)}
                  >
                    {done ? 'Preguntada' : sending === i ? 'Preguntando…' : 'Preguntar'}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <p className="m pres-hint">Para preguntar otra cosa, selecciona unas líneas del diff.</p>
    </section>
  );
}
