import { Fragment, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { type SnapshotItem, useSession, useShell } from '@apps/dashboard/src/shell/hooks.js';
import type { SpecMessage, SpecSession } from '@apps/dashboard/src/lib/spec.js';
import { answerText, ASK_ID, keepPicked, pickedOf, type SpecQuestion } from './questions.js';
import { Later } from './Later.js';
import { send } from './send.js';

// Several questions at once (#1219), as steps: a circle and a word for each,
// joined by a line, and Enviar at the end. One question in sight, with its
// answers in a list (1, 2… and «Otra respuesta»); picking one marks its
// step and goes to the next. Enviar shows what was picked and sends it as
// one message, a line per question. Keys: 1–N pick, ← → change step.
export function QuestionSteps({ m, item, session, onLater }: { m: SpecMessage; item: SnapshotItem; session: SpecSession; onLater: () => void }) {
  const me = useSession();
  const shell = useShell();
  const key = `${session.id}:${m.n}`;
  const asks = m.questions;
  const [picked, setPicked] = useState(() => pickedOf(key));
  const [at, setAt] = useState(() => firstOpen(asks, pickedOf(key)));
  const block = useRef<HTMLDivElement>(null);
  useEffect(() => keepPicked(key, picked), [key, picked]);

  const choose = (i: number, text: string) => {
    const next = { ...picked };
    if (text) next[i] = text;
    else delete next[i];
    setPicked(next);
    if (text) setAt(nextOpen(asks, next, i));
    block.current?.focus();
  };
  const submit = async () => {
    if (await send(item, session, me.me, answerText(asks, picked), [], shell.toast)) keepPicked(key, {});
  };
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).matches('input, textarea')) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      setAt(Math.max(0, Math.min(asks.length, at + (e.key === 'ArrowRight' ? 1 : -1))));
      return;
    }

    const q = asks[at];
    const n = Number(e.key);
    if (!q || !Number.isInteger(n) || n < 1) return;
    if (n <= q.options.length) choose(at, q.options[n - 1]!.text);
    else if (n === q.options.length + 1) {
      e.preventDefault();
      block.current?.querySelector<HTMLInputElement>('.qo.other input')?.focus();
    }
  };

  return (
    <div className="ask qblock" id={ASK_ID} ref={block} tabIndex={-1} onKeyDown={keys}>
      <p className="lbl">Te toca responder</p>
      <Steps asks={asks} picked={picked} at={at} onStep={setAt} />
      {at < asks.length ? (
        <>
          <Later n={m.later} onLater={onLater} />
          <Question key={at} q={asks[at]!} picked={picked[at]} onPick={(text) => choose(at, text)} />
        </>
      ) : (
        <Summary asks={asks} picked={picked} onSend={() => void submit()} />
      )}
    </div>
  );
}

// The steps: answered ones with ✓ and the line out of them in green; the open one in bold.
function Steps({ asks, picked, at, onStep }: { asks: SpecQuestion[]; picked: Record<number, string>; at: number; onStep: (i: number) => void }) {
  return (
    <div className={`qtabs${asks.length > 3 ? ' tight' : ''}`} role="tablist" aria-label="Preguntas">
      {asks.map((q, i) => (
        <Fragment key={i}>
          <button type="button" role="tab" className="qt" aria-selected={i === at} title={q.text} onClick={() => onStep(i)}>
            {picked[i] ? <Check /> : <span className="qn" />}
            {q.header}
          </button>
          <span className={`ln${picked[i] ? ' ok' : ''}`} aria-hidden="true" />
        </Fragment>
      ))}
      <button
        type="button"
        role="tab"
        className="qt send"
        aria-selected={at === asks.length}
        title="Revisar y enviar"
        aria-label="Enviar"
        onClick={() => onStep(asks.length)}
      >
        <svg className="sd" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 19V5M5 12l7-7 7 7" />
        </svg>
        <span className="w">Enviar</span>
      </button>
    </div>
  );
}

function Question({ q, picked, onPick }: { q: SpecQuestion; picked: string | undefined; onPick: (text: string) => void }) {
  const mine = picked && !q.options.some((o) => o.text === picked) ? picked : '';
  const [other, setOther] = useState(mine);

  return (
    <>
      <p className="q">{q.text}</p>
      {q.why && <p className="ask-why">{q.why}</p>}
      <div className="qopts">
        {q.options.map((o, i) => (
          <button key={i} type="button" className="qo" aria-pressed={picked === o.text} onClick={() => onPick(o.text)}>
            <span className="key">{i + 1}</span>
            <span className="t">{o.text}</span>
            {o.recommended && <span className="rec">recomendada</span>}
          </button>
        ))}
        <label className={`qo other${mine ? ' on' : ''}`}>
          <span className="key">{q.options.length + 1}</span>
          <input
            value={other}
            placeholder="Otra respuesta"
            aria-label="Otra respuesta"
            onChange={(e) => setOther(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              onPick(other.trim());
            }}
          />
        </label>
      </div>
    </>
  );
}

// What was picked, per question, and the button that sends it all.
function Summary({ asks, picked, onSend }: { asks: SpecQuestion[]; picked: Record<number, string>; onSend: () => void }) {
  const n = asks.filter((_, i) => picked[i]).length;

  return (
    <>
      <ul className="qsum">
        {asks.map((q, i) => (
          <li key={i}>
            <span className="h">{q.header}</span>
            <span className={picked[i] ? '' : 'none'}>{picked[i] ?? 'sin responder'}</span>
          </li>
        ))}
      </ul>
      <div className="qacts">
        {n < asks.length && <span className="tot">Lo que quede sin responder, ronin lo vuelve a preguntar.</span>}
        <button type="button" className="btn-s primary" disabled={n === 0} onClick={onSend}>
          {n === 1 ? 'Enviar la respuesta' : `Enviar ${n} respuestas`}
        </button>
      </div>
    </>
  );
}

function Check() {
  return (
    <svg className="ck" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3.5 8.5l3 3 6-7" />
    </svg>
  );
}

// The first question without an answer, or Enviar.
function firstOpen(asks: SpecQuestion[], picked: Record<number, string>): number {
  const i = asks.findIndex((_, j) => !picked[j]);

  return i < 0 ? asks.length : i;
}

// After answering `i`: the next one without an answer, or Enviar.
function nextOpen(asks: SpecQuestion[], picked: Record<number, string>, i: number): number {
  const next = asks.findIndex((_, j) => j > i && !picked[j]);

  return next < 0 ? asks.length : next;
}
