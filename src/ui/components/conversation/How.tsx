import { useState, type ReactNode } from 'react';
import './how.css';
import { isAnswer, usePaced } from './pace.js';
import type { Message, Step } from './types.js';
import { Doing, elapsed } from './Working.js';

// ronin's answer in any conversation, and how it got there: one line over
// it, which says what it's doing while it works and «Cómo lo hizo» once it
// ends, and opens what it said and did, in order. While it works, under the
// line goes only the last thing it said, in the place of the answer.

// What it said, and the steps that came after: what for, and what it did.
export interface Stretch {
  said: string;
  steps: string[];
}

export function stretches(steps: Step[]): Stretch[] {
  const all: Stretch[] = [];
  for (const step of steps) {
    if (typeof step !== 'string') all.push({ said: step.said, steps: [] });
    else if (all.length) all.at(-1)!.steps.push(step);
    else all.push({ said: '', steps: [step] });
  }

  return all;
}

const done = (steps: Step[]) => steps.filter((s) => typeof s === 'string');

interface Props {
  m: Message;
  // Its text so far, while it works.
  live: string;
  phrases?: string[] | undefined;
  text: (text: string) => ReactNode;
}

export function Answer({ m, live, phrases, text }: Props) {
  const [open, setOpen] = useState(false);
  const working = m.status === 'working';
  const steps = m.steps ?? [];
  const now = usePaced(working ? live : '');
  // What it's saying is only in its text until a step comes after it.
  const last = steps.findLast((s) => typeof s !== 'string');
  const saying = open && working && live !== '' && !isAnswer(live) && last?.said !== live;
  const how = stretches(saying ? [...steps, { said: live }] : steps);

  return (
    <>
      {how.length > 0 ? (
        <details className={`cv-how${working ? ' on' : ''}`} open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
          <summary className="cv-line">
            {working ? <Doing steps={done(steps)} since={m.at} phrases={phrases} /> : <Ended m={m} />}
            <Chevron />
          </summary>
          <ol>
            {how.map((s, i) => (
              <li key={i}>
                {s.said && <p>{plain(s.said)}</p>}
                {s.steps.map((step, j) => (
                  <div key={j}>{step}</div>
                ))}
              </li>
            ))}
          </ol>
        </details>
      ) : (
        working && (
          <div className="cv-how on">
            <div className="cv-line" aria-live="polite">
              <Doing steps={[]} since={m.at} phrases={phrases} />
            </div>
          </div>
        )
      )}
      {!working && <div className="bubble">{text(m.text)}</div>}
      {working && isAnswer(now.text) && <div className="bubble">{text(now.text)}</div>}
      {working && !isAnswer(now.text) && !open && (
        <div className="bubble cv-saying">
          {now.text && (
            <div key={now.at} className="cv-phrase">
              {text(now.text)}
            </div>
          )}
        </div>
      )}
    </>
  );
}

function Ended({ m }: { m: Message }) {
  return (
    <>
      <span>Cómo lo hizo</span>
      {m.endedAt && <span className="sw-time">{elapsed(Date.parse(m.endedAt) - Date.parse(m.at))}</span>}
    </>
  );
}

// Among the steps it's read as a line: without the Markdown's marks.
const plain = (text: string) => text.replace(/\*\*|`/g, '');

function Chevron() {
  return (
    <svg className="ch" viewBox="0 0 24 24" aria-hidden="true">
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}
