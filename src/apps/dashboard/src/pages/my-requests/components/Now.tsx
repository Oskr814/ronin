import type { ReactNode } from 'react';
import { showChat } from '@apps/dashboard/src/shell/state/chat.js';
import type { Detail, Me } from '../api.js';
import { DecisionButtons, type Deciding } from './Decide.js';

type Card = (cls: string, k: ReactNode, title: string, text: string, acts?: ReactNode) => ReactNode;

// What comes next in a request, for the person who asked: whose turn it is
// and what to do. Without the issue, the pull request or the runs.
export function Now({ d, mails, chatShown, onDecide }: { d: Detail; mails: Me['mails']; chatShown: boolean; onDecide: (how: Deciding) => void }) {
  const card: Card = (cls, k, title, text, acts = null) => (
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

  if (d.advance) return <Advanced d={d} deployedMail={mails.deployed} card={card} />;

  // An email is promised only to who gets it.
  const mail = mails.answer ? ' Cuando esté, llega un correo.' : '';
  switch (d.status) {
    case 'thinking':
      return card('running', live, 'Se está leyendo tu pedido', `Se revisa la aplicación para ver qué tomaría.${mail}`);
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
      return card('running', live, 'Se está armando el prototipo', `Muestra cómo quedaría el cambio.${mail}`);
    case 'reproducing':
      return card('running', live, 'Se está reproduciendo el error', `Se siguen tus pasos en una copia de la aplicación con datos de prueba.${mail}`);
    case 'proposed':
      return card(
        'waiting',
        mine,
        '¿Así te sirve?',
        `${d.worded ? 'La propuesta' : 'El prototipo'} está en el chat.${d.adjustmentsLeft > 0 ? ' Si algo no te convence, se puede pedir un cambio ahí.' : ''}`,
        <DecisionButtons onDecide={onDecide} />,
      );
    case 'awaiting-dev':
      return card('running', team, 'El equipo revisa tu pedido', `Decide si se hace y cómo.${mails.updates ? ' Cuando lo decida, llega un correo.' : ''}`);
    case 'big':
      return card('running', team, 'El equipo define cómo hacerlo', 'Es más que un ajuste chico. Aquí se ve cuando empiece.');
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

const day = (iso: string) => new Date(iso).toLocaleDateString('es', { day: 'numeric', month: 'long' });

// Once the team is at it (#1467): being made, reviewed, to come out, or
// there. Without the pull request or the deploy, which the person doesn't know.
function Advanced({ d, deployedMail, card }: { d: Detail; deployedMail: boolean; card: Card }) {
  const { state, parts, startedAt } = d.advance!;
  const fix = d.kind === 'error';
  const what = fix ? 'el arreglo' : 'el cambio';
  const What = fix ? 'El arreglo' : 'El cambio';
  const team = 'Ahora · con el equipo';

  switch (state) {
    case 'working': {
      const since = startedAt ? `Empezó el ${day(startedAt)}. ` : '';
      if (!parts) return card('running', team, `Se está haciendo ${what}`, `${since}Cuando esté hecho, el equipo lo revisa.`);

      const done = parts.done === 0 ? 'Todavía no hay ninguna lista.' : parts.done === 1 ? 'Una ya está hecha.' : `${parts.done} ya están hechas.`;

      return card('running', team, `Se está haciendo ${what}, en ${parts.total} partes`, `${since}${done}`);
    }
    case 'review':
      return card('running', team, `${What} está hecho y el equipo lo revisa`, 'Falta que lo aprueben para que salga en la aplicación.');
    case 'merged':
      return card(
        'running',
        'Ahora · falta publicarlo',
        'Está aprobado y espera la próxima actualización',
        `Todavía no se ve en la aplicación. Cuando salga, se avisa aquí${deployedMail ? ' y por correo' : ''}.`,
      );
    case 'live': {
      const at = d.history.find((h) => h.step === 'deployed')?.at;

      return card('closed', 'Listo', 'Ya está en la aplicación', `${at ? `Salió el ${day(at)}. ` : ''}Si no aparece, vuelve a cargar la página.`);
    }
    default:
      return d.status === 'done'
        ? card('closed', 'Listo', `${What} está hecho`, 'Sale en la próxima actualización de la aplicación.')
        : card('closed', 'Listo', 'El equipo lo resolvió', 'Si falta algo, se puede pedir desde la lista.');
  }
}
