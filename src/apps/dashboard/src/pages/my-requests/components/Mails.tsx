import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { ok } from '@ui/api-client.js';
import { client, ended, ME_KEY, type Me } from '../api.js';

type Topic = keyof Me['mails'];
const TOPICS: Array<[Topic, string, string]> = [
  ['answer', 'Cuando hace falta tu respuesta', 'Una pregunta, el prototipo o un mensaje del equipo. Un pedido sin respuesta se cancela solo.'],
  ['updates', 'Novedades de tus pedidos', 'Cuando lo recibe el equipo y cuando queda listo, se resuelve o se cierra.'],
  ['deployed', 'Cuando sale una actualización', 'Cuando lo nuevo ya está en tus aplicaciones.'],
];

// The emails about their requests they want (#461): each switch saves on its
// own, and goes back if it couldn't.
export function Mails({ me, close }: { me: Me; close: () => void }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const put = (mails: Me['mails']) => queryClient.setQueryData<Me>(ME_KEY, (m) => (m ? { ...m, mails } : m));
  const toggle = async (topic: Topic) => {
    const before = me.mails;
    setError(null);
    put({ ...before, [topic]: !before[topic] });
    try {
      put((await ok(client.mails.$post({ json: { [topic]: !before[topic] } }))).mails);
    } catch (e) {
      put(before);
      if (!ended(e)) setError('No se pudo guardar. Se puede volver a intentar.');
    }
  };

  return createPortal(
    <div
      className="scrim"
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') close();
      }}
    >
      <div className="dlg" role="dialog" aria-modal="true" aria-labelledby="mr-mails-t">
        <h2 id="mr-mails-t">Correos</h2>
        {TOPICS.map(([topic, label, help]) => (
          <div key={topic} className="mr-mail">
            <span id={`mr-mail-${topic}`}>
              <b>{label}</b>
              <small>{help}</small>
            </span>
            <button
              type="button"
              className="aj-sw"
              role="switch"
              aria-checked={me.mails[topic]}
              aria-labelledby={`mr-mail-${topic}`}
              onClick={() => void toggle(topic)}
            />
          </div>
        ))}
        {error && (
          <p className="bad" role="alert">
            {error}
          </p>
        )}
        <div className="foot-d">
          <button type="button" className="btn-s" autoFocus onClick={close}>
            Cerrar
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
