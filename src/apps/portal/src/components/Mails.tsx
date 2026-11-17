import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { client, ok, type Me } from '../api.js';

// The emails about their requests the person wants (#461), in three groups.
// Each switch saves on its own; if the server says no, it goes back.

type Topic = keyof Me['mails'];

const GROUPS: [Topic, string, string][] = [
  [
    'answer',
    'Cuando te preguntamos algo o te escribimos',
    'Una pregunta de ronin, la propuesta, el prototipo, el recordatorio de que tu pedido espera y los mensajes del equipo. Apagado, entra al portal para verlos: un pedido sin respuesta se cancela solo.',
  ],
  [
    'updates',
    'Novedades de tus pedidos',
    'Cuando lo recibe el equipo, cuando queda listo para la próxima actualización, y cuando se resuelve, se cierra o se cancela.',
  ],
  ['deployed', 'Cuando sale una actualización', 'Cuando una actualización de tus aplicaciones ya está en la aplicación.'],
];

export function Mails({ me, onClose }: { me: Me; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const toggle = async (topic: Topic) => {
    const before = me.mails;
    const next = { ...before, [topic]: !before[topic] };
    setError(null);
    queryClient.setQueryData<Me>(['me'], { ...me, mails: next });
    try {
      const { mails } = await ok(client.mails.$post({ json: { [topic]: next[topic] } }));
      queryClient.setQueryData<Me>(['me'], (m) => (m ? { ...m, mails } : m));
    } catch {
      queryClient.setQueryData<Me>(['me'], (m) => (m ? { ...m, mails: before } : m));
      setError('No se pudo guardar. Intenta de nuevo.');
    }
  };
  return (
    <section className="mails" aria-labelledby="mails-t">
      <div className="mails-h">
        <h3 id="mails-t">Correos</h3>
        <button className="btn" onClick={onClose}>
          Listo
        </button>
      </div>
      {GROUPS.map(([topic, label, help]) => (
        <label key={topic} className="mail-opt">
          <input type="checkbox" role="switch" checked={me.mails[topic]} onChange={() => void toggle(topic)} />
          <span>
            <b>{label}</b>
            <small>{help}</small>
          </span>
        </label>
      ))}
      <p className="mails-f">La invitación y el cambio de contraseña siempre llegan.</p>
      {error && (
        <p className="bad" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
