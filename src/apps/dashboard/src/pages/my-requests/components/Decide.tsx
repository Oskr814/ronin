import { useState } from 'react';
import { createPortal } from 'react-dom';
import { ok } from '@ui/api-client.js';
import { NO_PRIORITY, PriorityOption, priorityPayload, priorityProblem, type PriorityDraft } from '@ui/components/Priority.js';
import { client, params, type Detail, type Me } from '../api.js';
import { useAct } from '../useAct.js';

export type Deciding = 'approve' | 'pass' | 'cancel';

export function DecisionButtons({ onDecide }: { onDecide: (how: Deciding) => void }) {
  return (
    <>
      <button type="button" className="btn-s primary" onClick={() => onDecide('approve')}>
        Aprobar
      </button>
      <button type="button" className="btn-s" onClick={() => onDecide('pass')}>
        Pasarlo al equipo
      </button>
    </>
  );
}

// Before something that can't be undone: what happens next, and what goes
// with it (that it's prioritario, or why it isn't what they wanted).
export function Decide({ how, d, me, close }: { how: Deciding; d: Detail; me: Me; close: () => void }) {
  const { act, sending, error, setError } = useAct();
  const [note, setNote] = useState('');
  const [priority, setPriority] = useState<PriorityDraft>(NO_PRIORITY);
  const shown = d.worded ? 'la propuesta' : 'el prototipo';
  const says = {
    approve: { title: `¿Aprobar ${shown}?`, text: `El equipo lo revisa y el cambio se hace como lo muestra ${shown}.`, go: 'Aprobar' },
    pass: { title: '¿Pasarlo al equipo?', text: `El equipo ve el pedido, la conversación y ${shown}, y decide cómo seguir.`, go: 'Pasarlo al equipo' },
    cancel: { title: '¿Cancelar el pedido?', text: 'Se deja de trabajar en él. No se puede deshacer, pero se puede pedir otra vez.', go: 'Cancelar el pedido' },
  }[how];

  const send = async () => {
    const marked = how === 'approve' ? priorityPayload(priority) : undefined;
    const problem = how === 'approve' ? priorityProblem(priority) : null;
    if (problem) return setError(problem);

    const done = await act(() =>
      how === 'cancel'
        ? ok(client.requests[':n'].cancel.$post(params(d.number)))
        : ok(
            client.requests[':n'].decision.$post({
              ...params(d.number),
              json: { decision: how === 'approve' ? 'aprobar' : 'rechazar', text: note.trim(), ...(marked ? { priority: marked } : {}) },
            }),
          ),
    );
    if (done) close();
  };

  return createPortal(
    <div
      className="scrim"
      onClick={(event) => {
        if (event.target === event.currentTarget && !sending) close();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !sending) close();
      }}
    >
      <div className="dlg" role="dialog" aria-modal="true" aria-labelledby="mr-dlg-t">
        <h2 id="mr-dlg-t">{says.title}</h2>
        <p className="help">{says.text}</p>
        {how === 'approve' && (
          <PriorityOption
            me={me}
            value={priority}
            onChange={(next) => {
              setPriority(next);
              setError(null);
            }}
          />
        )}
        {how === 'pass' && (
          <label className="field">
            <span>Qué no te convenció (opcional)</span>
            <textarea rows={3} maxLength={4000} value={note} onChange={(event) => setNote(event.target.value)} />
          </label>
        )}
        {error && (
          <p className="bad" role="alert">
            {error}
          </p>
        )}
        <div className="foot-d">
          <button type="button" className={`btn-s ${how === 'cancel' ? 'danger-solid' : 'primary'}`} disabled={sending} autoFocus onClick={() => void send()}>
            {sending ? 'Enviando…' : says.go}
          </button>
          <button type="button" className="btn-s" disabled={sending} onClick={close}>
            Volver
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
