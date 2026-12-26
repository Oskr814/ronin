import { useEffect, useState } from 'react';
import { ok } from '@ui/api-client.js';
import { QuestionSteps, type Picked } from '@ui/components/conversation/QuestionSteps.js';
import { asSteps, payload } from '../answers.js';
import { client, params, type AskMessage, type Detail } from '../api.js';
import { useAct } from '../useAct.js';

// What was picked, by message, while the person goes elsewhere in the page;
// the box sends it too, with what they write (Chat.tsx).
const kept = new Map<string, Picked>();
export const pickedFor = (n: number, message: number): Picked => kept.get(`${n}:${message}`) ?? {};

// The questions of a request, as the spec's (#1219): by steps while they
// wait for the person, and plain text once answered.
export function Questions({ d, m, open }: { d: Detail; m: AskMessage; open: boolean }) {
  const questions = m.questions!;
  const key = `${d.number}:${m.id}`;
  const [picked, setPicked] = useState<Picked>(() => kept.get(key) ?? {});
  const { act, sending, error } = useAct();
  useEffect(() => {
    kept.set(key, picked);
  }, [key, picked]);

  if (!open)
    return (
      <div className="ask done">
        {questions.map((q) => (
          <p key={q.id} className="q">
            {q.text}
          </p>
        ))}
      </div>
    );

  const send = () =>
    act(() => ok(client.requests[':n'].interview.$post({ ...params(d.number), json: { answers: payload(questions, picked), note: '', images: [] } })));

  return (
    <>
      <QuestionSteps
        asks={asSteps(questions)}
        picked={picked}
        onPicked={setPicked}
        onSend={() => void send()}
        left="Lo que quede sin responder lo decide el equipo."
        skippable
        sending={sending}
      />
      {error && (
        <p className="bad" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
