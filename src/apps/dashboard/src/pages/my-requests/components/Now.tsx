import type { ReactNode } from 'react';
import { showChat } from '@apps/dashboard/src/shell/state/chat.js';
import type { Detail } from '../api.js';
import { DecisionButtons, type Deciding } from './Decide.js';

// What comes next in a request, for the person who asked: whose turn it is
// and what to do. Without the issue, the pull request or the runs.
export function Now({ d, chatShown, onDecide }: { d: Detail; chatShown: boolean; onDecide: (how: Deciding) => void }) {
  const card = (cls: string, k: ReactNode, title: string, text: string, acts: ReactNode = null) => (
    <div className={`pd-now ${cls}`}>
      <div className="k">{k}</div>
      <div className="t">{title}</div>
      <div className="d">{text}</div>
      {acts && <div className="acts">{acts}</div>}
    </div>
  );
  const mine = 'Ahora · te toca a ti';
  const team = 'Ahora · con el equipo';
  const live = (
    <>
      <span className="dot live" /> Ahora
    </>
  );
  const toChat = chatShown ? null : (
    <button type="button" className="btn-s primary" onClick={() => showChat(false)}>
      Ir al chat
    </button>
  );
  if (d.replyToTeam) return card('waiting', team, 'El equipo te escribió', 'Su mensaje está en el chat. Se le puede responder ahí mismo.', toChat);

  if (d.stopped) return card('waiting', mine, 'Se detuvo', 'Se puede seguir desde el chat, o cancelar el pedido.', toChat);

  const mail = 'Cuando esté, llega un correo.';
  switch (d.status) {
    case 'thinking':
      return card('running', live, 'Se está leyendo tu pedido', `Se revisa la aplicación para ver qué tomaría. ${mail}`);
    case 'asking':
      return card('waiting', mine, 'Falta un detalle', 'La pregunta está en el chat.', toChat);
    case 'interviewing':
      return card(
        'waiting',
        mine,
        'Faltan unos detalles',
        'Las preguntas están en el chat. Lo que no sepas se puede dejar sin responder: lo decide el equipo.',
        toChat,
      );
    case 'confirming':
      return card('waiting', mine, '¿Se entendió bien?', 'El resumen está en el chat. Al confirmarlo, pasa al equipo.', toChat);
    case 'answered':
      return card('closed', 'Ahora', 'Ya tiene respuesta', 'Está en el chat. Si hace falta algo más, se puede seguir ahí.', toChat);
    case 'minor':
      return card('running', live, 'Se está armando el prototipo', `Muestra cómo quedaría el cambio. ${mail}`);
    case 'reproducing':
      return card('running', live, 'Se está reproduciendo el error', `Se siguen tus pasos en una copia de la aplicación con datos de prueba. ${mail}`);
    case 'proposed':
      return card(
        'waiting',
        mine,
        '¿Así te sirve?',
        `${d.worded ? 'La propuesta' : 'El prototipo'} está en el chat.${d.adjustmentsLeft > 0 ? ' Si algo no te convence, se puede pedir un cambio ahí.' : ''}`,
        <DecisionButtons onDecide={onDecide} />,
      );
    case 'awaiting-dev':
      return card('running', team, 'El equipo revisa tu pedido', 'Cuando lo decida, llega un correo.');
    case 'big':
      return card('running', team, 'El equipo define cómo hacerlo', 'Es más que un ajuste chico. Cuando avance, llega un correo.');
    case 'approved':
    case 'fixing':
      return card(
        'running',
        team,
        d.status === 'fixing' ? 'El arreglo está en desarrollo' : 'El cambio está en desarrollo',
        'Cuando esté listo, llega un correo.',
      );
    case 'done':
      return card(
        'closed',
        'Listo',
        'El cambio está hecho',
        d.history.some((h) => h.step === 'deployed') ? 'Ya está en la aplicación.' : 'Sale en la próxima actualización de la aplicación.',
      );
    case 'resolved':
      return card('closed', 'Listo', 'El equipo lo resolvió', 'Si falta algo, se puede pedir desde la lista.');
    case 'declined':
      return card('closed', 'Cerrado', 'No se hará por ahora', 'El motivo está en el chat.', toChat);
    default:
      return card(
        'closed',
        'Cerrado',
        'Se canceló',
        d.expired === 'unanswered'
          ? 'No hubo respuesta a tiempo. Si todavía hace falta, se puede pedir otra vez.'
          : 'Si todavía hace falta, se puede pedir otra vez.',
      );
  }
}
