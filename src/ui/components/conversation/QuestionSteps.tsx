import { Fragment, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

// Several questions at once (#1219), as steps: a circle and a word for each,
// joined by a line, and Enviar at the end. One question in sight, with its
// answers in a list (1, 2… and «Otra respuesta»); picking one marks its
// step and goes to the next. Enviar shows what was picked and sends it all.
// Keys: 1–N pick, ← → change step. The spec's conversation and a request's
// (#1467) ask with it; the page's CSS styles .qblock.

export interface StepQuestion {
  // Its step's word.
  header: string;
  text: string;
  why?: string | null;
  // None: it's answered in words.
  options: Array<{ text: string; recommended?: boolean }>;
  // Several of them, not one.
  many?: boolean;
  // Whether it takes another answer than its options; it does unless said.
  other?: boolean;
  placeholder?: string;
}

// What was picked for each question, by its place: one, or several.
export type Picked = Record<number, string[]>;

export function QuestionSteps({
  asks,
  picked,
  onPicked,
  onSend,
  id,
  above,
  // Said over Enviar while some have no answer.
  left,
  // Whether they can be sent with none answered (the team decides them).
  skippable = false,
  sending = false,
}: {
  asks: StepQuestion[];
  picked: Picked;
  onPicked: (picked: Picked) => void;
  onSend: () => void;
  id?: string;
  above?: ReactNode;
  left: string;
  skippable?: boolean;
  sending?: boolean;
}) {
  const [at, setAt] = useState(() => firstOpen(asks, picked));
  const block = useRef<HTMLDivElement>(null);

  const answer = (i: number, texts: string[], stay = false) => {
    const next = { ...picked };
    if (texts.length) next[i] = texts;
    else delete next[i];
    onPicked(next);
    if (texts.length && !stay) setAt(nextOpen(asks, next, i));
    if (!stay) block.current?.focus();
  };
  const pick = (i: number, text: string) => {
    if (!asks[i]!.many) return answer(i, [text]);

    const now = picked[i] ?? [];
    answer(i, now.includes(text) ? now.filter((t) => t !== text) : [...now, text], true);
  };
  const skip = (i: number) => {
    answer(i, []);
    setAt(i + 1);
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
    if (n <= q.options.length) pick(at, q.options[n - 1]!.text);
    else if (n === q.options.length + 1) {
      e.preventDefault();
      block.current?.querySelector<HTMLInputElement>('.qo.other input')?.focus();
    }
  };

  const q = asks[at];
  return (
    <div className="ask qblock" {...(id ? { id } : {})} ref={block} tabIndex={-1} onKeyDown={keys}>
      <p className="lbl">Te toca responder</p>
      <Steps asks={asks} picked={picked} at={at} onStep={setAt} />
      {q ? (
        <>
          {above}
          <Question
            key={at}
            q={q}
            picked={picked[at] ?? []}
            onPick={(text) => pick(at, text)}
            onAnswer={(texts, stay) => answer(at, texts, stay)}
            onNext={() => setAt(at + 1)}
            {...(skippable ? { onSkip: () => skip(at) } : {})}
          />
        </>
      ) : (
        <Summary asks={asks} picked={picked} left={left} skippable={skippable} sending={sending} onSend={onSend} />
      )}
    </div>
  );
}

// The steps: answered ones with ✓ and the line out of them in green; the open one in bold.
function Steps({ asks, picked, at, onStep }: { asks: StepQuestion[]; picked: Picked; at: number; onStep: (i: number) => void }) {
  return (
    <div className={`qtabs${asks.length > 3 ? ' tight' : ''}${asks.length > 4 ? ' dots' : ''}`} role="tablist" aria-label="Preguntas">
      {asks.map((q, i) => (
        <Fragment key={i}>
          <button type="button" role="tab" className="qt" aria-selected={i === at} aria-label={q.header} title={q.text} onClick={() => onStep(i)}>
            {picked[i] ? <Check /> : <span className="qn" />}
            <span className="h">{q.header}</span>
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

function Question({
  q,
  picked,
  onPick,
  onAnswer,
  onNext,
  onSkip,
}: {
  q: StepQuestion;
  picked: string[];
  onPick: (text: string) => void;
  onAnswer: (texts: string[], stay?: boolean) => void;
  onNext: () => void;
  onSkip?: () => void;
}) {
  const offered = picked.filter((t) => q.options.some((o) => o.text === t));
  const mine = picked.find((t) => !offered.includes(t)) ?? '';
  const [other, setOther] = useState(mine);
  const words = q.options.length === 0;
  // Written and not taken yet, it isn't lost on the way to the next one.
  const keep = (stay: boolean) => {
    const text = other.trim();
    if (text !== mine) onAnswer([...(q.many ? offered : text ? [] : offered), ...(text ? [text] : [])], stay);
  };

  return (
    <>
      <p className="q">{q.text}</p>
      {q.why && <p className="ask-why">{q.why}</p>}
      <div className="qopts">
        {q.options.map((o, i) => (
          <button key={i} type="button" className="qo" aria-pressed={picked.includes(o.text)} onClick={() => onPick(o.text)}>
            <span className="key">{i + 1}</span>
            <span className="t">{o.text}</span>
            {o.recommended && <span className="rec">recomendada</span>}
          </button>
        ))}
        {(words || q.other !== false) && (
          <label className={`qo other${mine ? ' on' : ''}`}>
            {!words && <span className="key">{q.options.length + 1}</span>}
            <input
              value={other}
              placeholder={q.placeholder ?? (words ? 'Tu respuesta' : 'Otra respuesta')}
              aria-label={words ? q.text : 'Otra respuesta'}
              onChange={(e) => setOther(e.target.value)}
              onBlur={() => keep(true)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return;
                e.preventDefault();
                if (other.trim() === mine && mine) onNext();
                else keep(Boolean(q.many));
              }}
            />
          </label>
        )}
      </div>
      {(onSkip || q.many) && (
        <div className="qskip">
          {q.many && picked.length > 0 ? (
            <button type="button" className="btn-s" onClick={onNext}>
              Siguiente
            </button>
          ) : (
            onSkip && (
              <button type="button" className="link" onClick={onSkip}>
                Dejar sin responder
              </button>
            )
          )}
        </div>
      )}
    </>
  );
}

// What was picked, per question, and the button that sends it all.
function Summary({
  asks,
  picked,
  left,
  skippable,
  sending,
  onSend,
}: {
  asks: StepQuestion[];
  picked: Picked;
  left: string;
  skippable: boolean;
  sending: boolean;
  onSend: () => void;
}) {
  const n = asks.filter((_, i) => picked[i]).length;

  return (
    <>
      <ul className="qsum">
        {asks.map((q, i) => (
          <li key={i}>
            <span className="h">{q.header}</span>
            <span className={picked[i] ? '' : 'none'}>{picked[i]?.join(' · ') ?? 'sin responder'}</span>
          </li>
        ))}
      </ul>
      <div className="qacts">
        {n < asks.length && <span className="tot">{left}</span>}
        <button type="button" className="btn-s primary" disabled={sending || (n === 0 && !skippable)} onClick={onSend}>
          {sending ? 'Enviando…' : n === 0 && skippable ? 'Enviar sin responder' : n === 1 ? 'Enviar la respuesta' : `Enviar ${n} respuestas`}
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
function firstOpen(asks: StepQuestion[], picked: Picked): number {
  const i = asks.findIndex((_, j) => !picked[j]);

  return i < 0 ? asks.length : i;
}

// After answering `i`: the next one without an answer, or Enviar.
function nextOpen(asks: StepQuestion[], picked: Picked, i: number): number {
  const next = asks.findIndex((_, j) => j > i && !picked[j]);

  return next < 0 ? asks.length : next;
}
