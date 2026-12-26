import { useEffect, useLayoutEffect, useRef } from 'react';
import { ok } from '@ui/api-client.js';
import { Card } from '@ui/components/conversation/Card.js';
import { Conversation } from '@ui/components/conversation/Conversation.js';
import { followEnd } from '@ui/components/conversation/follow.js';
import { payload } from '../answers.js';
import { client, params, type Detail, type Me } from '../api.js';
import { openQuestions } from '../model.js';
import { useAct } from '../useAct.js';
import { requestDraft } from '../talk.js';
import type { Sent } from '../useSent.js';
import { Box } from './Box.js';
import { Column } from './Column.js';
import { DecisionButtons, type Deciding } from './Decide.js';
import { History, type Others } from './History.js';
import { Messages } from './Messages.js';
import { Prototype } from './Prototype.js';
import { pickedFor } from './Questions.js';

// What the box says while it can be written to; null, it can't now.
function boxFor(d: Detail): { placeholder: string; label: string } | null {
  if (d.asker) return null;
  if (d.replyToTeam) return { placeholder: 'Responde al equipo', label: 'Responder al equipo' };
  if (d.status === 'interviewing') return { placeholder: 'O responde con tus palabras', label: 'Responder' };
  if (d.status === 'confirming') return d.interview.correctionsLeft > 0 ? { placeholder: 'Escribe qué corregir o qué falta', label: 'Corregir' } : null;
  if (d.status === 'proposed') return d.adjustmentsLeft > 0 ? { placeholder: 'Escribe qué cambiarías', label: 'Pedir un cambio' } : null;
  if (d.stopped) return { placeholder: 'Escribe cómo seguir', label: 'Escribir' };
  if (d.status === 'asking') return { placeholder: 'Escribe tu respuesta', label: 'Responder' };
  if (d.status === 'answered') return { placeholder: 'Escribe un mensaje', label: 'Escribir' };
  if (d.interruptible) return { placeholder: 'Agrega o corrige algo', label: 'Escribir' };

  return null;
}

// Why it can't: what it waits for, or that nothing is left to say.
function quiet(d: Detail, mails: Me['mails']): string {
  if (d.asker) return `Este pedido es de ${d.asker}. Se puede leer, y solo ${d.asker} escribe en él.`;
  if (d.status === 'proposed') return 'No quedan más cambios para este pedido: se puede aprobar o pasar al equipo.';
  if (d.status === 'confirming') return 'No quedan más correcciones: lo que falte se ve con el equipo.';
  if (['thinking', 'minor', 'reproducing'].includes(d.status))
    return mails.answer ? 'Se puede cerrar la página: cuando esté, llega un correo.' : 'Se puede cerrar la página: sigue sin ella.';
  if (d.advance?.state === 'merged') return 'El cambio está aprobado y sale en la próxima actualización de la aplicación.';
  if (['awaiting-dev', 'approved', 'fixing', 'big'].includes(d.status)) return 'Lo tiene el equipo. Si necesita algo, te escribe aquí.';

  return 'Este pedido está cerrado. Para algo más, se puede pedir desde la lista.';
}

// A request's conversation, in the right column (#1467).
export function Chat({ d, me, sent, others, onDecide }: { d: Detail; me: Me; sent: Sent; others: Others; onDecide: (how: Deciding) => void }) {
  const scroller = useRef<HTMLDivElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  const { act, sending, error, setError } = useAct();
  // What couldn't be was said of how it was: it moved on, and the box says what goes now.
  useEffect(() => setError(null), [d.status, setError]);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [d.number]);
  useEffect(() => followEnd(scroller.current, thread.current), [d.number]);

  const draftKey = requestDraft(me.email, d.number);
  const send = async (text: string, images: string[]) => {
    const at = params(d.number);
    const questions = openQuestions(d);
    const asked = d.messages.filter((m) => m.from === 'ronin').at(-1);
    const next = await act(() =>
      questions.length
        ? ok(client.requests[':n'].interview.$post({ ...at, json: { answers: payload(questions, pickedFor(d.number, asked!.id)), note: text, images } }))
        : d.status === 'confirming'
          ? ok(client.requests[':n'].understood.$post({ ...at, json: { ok: false, text, images } }))
          : ok(client.requests[':n'].messages.$post({ ...at, json: { text, images } })),
    );

    if (!next) return false;

    sent.hold(next, draftKey, { text, images });

    return true;
  };
  const stop = () => act(() => ok(client.requests[':n'].stop.$post(params(d.number))));
  const confirm = () => act(() => ok(client.requests[':n'].understood.$post({ ...params(d.number), json: { ok: true } })));
  const box = boxFor(d);

  return (
    <Column title="Conversación" sub={`P-${d.number}`} tools={<History others={others} current={d.number} started />} scroller={scroller}>
      <Conversation
        label="Conversación del pedido"
        ref={thread}
        composer={
          <div className="ctx-foot">
            {box ? (
              <Box
                {...box}
                draftKey={draftKey}
                sending={sending}
                error={error ?? sent.error}
                setError={setError}
                onSend={send}
                onStop={d.interruptible ? () => void stop() : undefined}
                onEdit={sent.held?.n === d.number ? () => void sent.edit() : undefined}
              />
            ) : (
              <p className={error ? 'ctx-err' : 'ctx-ro'}>{error ?? quiet(d, me.mails)}</p>
            )}
          </div>
        }
      >
        <Messages d={d} name={me.name} sent={sent} open={others.open} />
        {!d.asker && d.status === 'confirming' && (
          <Card
            title="¿Se entendió bien?"
            actions={
              <button type="button" className="btn-s primary" disabled={sending} onClick={() => void confirm()}>
                {sending ? 'Enviando…' : 'Enviarlo al equipo'}
              </button>
            }
          >
            {d.interview.correctionsLeft > 0 && <p>Si algo no es así, se puede corregir escribiéndolo abajo.</p>}
          </Card>
        )}
        <Prototype d={d} />
        {/* On a phone the conversation covers the request's page: what's decided there goes here too. */}
        {!d.asker && d.status === 'proposed' && (
          <div className="mr-decide">
            <DecisionButtons onDecide={onDecide} />
          </div>
        )}
      </Conversation>
    </Column>
  );
}
