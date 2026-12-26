import type { ReactNode } from 'react';
import { capital, type Words } from '@apps/dashboard/src/lib/words.js';
import { impactLine, type Detail, type RequestEvent } from '@apps/dashboard/src/pages/requests/model.js';

// How each event of a request's activity reads in its Actividad.

const TEST: Record<string, string> = { red: 'test en rojo', green: 'test de rojo a verde', none: 'sin un test que falle' };
const mailTo = (d: Detail, to: string) => (to === 'team' ? 'el equipo' : d.person);

export type Shown = [tone: string, icon: string, title: string, extra: ReactNode, small?: boolean];

// One event of its activity.
export function shownEvent(d: Detail, e: RequestEvent, w: Words): Shown {
  const who = d.person;
  const pr = (number: number) => `${w.change.the} ${w.change.ref(number)}`;
  switch (e.kind) {
    case 'worker':
      return ['', 'wait', e.by === 'tick' ? 'El tick vio el pedido sin worker y lanzó otro' : 'Se lanzó un worker', null, true];
    case 'failed':
      return [
        'crit',
        'crit',
        (
          {
            classify: 'Falló al leerlo',
            prototype: 'Falló un intento de prototipo',
            reproduce: 'Falló un intento de reproducción',
            worker: 'El worker falló',
          } as Record<string, string>
        )[e.step] ?? 'Falló',
        <div className="bx err">{e.error}</div>,
      ];
    case 'waiting':
      return [
        '',
        'wait',
        d.bug ? 'La reproducción esperó turno para levantar la aplicación' : 'El prototipo esperó turno para levantar la aplicación',
        null,
        true,
      ];
    case 'reproduced':
      return e.reproduced
        ? ['ok', 'ok', `Lo reprodujo (intento ${e.round})`, <span className="m">{TEST[e.test]}</span>, true]
        : ['warn', 'crit', `No lo pudo reproducir (intento ${e.round})`, <span className="m">{TEST[e.test]}</span>, true];
    case 'classified':
      return e.verdict === 'minor'
        ? [
            'ok',
            'ok',
            d.verdict?.kind === 'minor' && d.verdict.prototype === false ? 'Lo clasificó como cambio menor, sin prototipo' : 'Lo clasificó como cambio menor',
            d.verdict?.kind === 'minor' && d.verdict.proposal ? <div className="bx">{d.verdict.proposal}</div> : null,
          ]
        : e.verdict === 'error'
          ? ['run', 'run', 'Lo leyó como un reporte de error', d.bug?.steps ? <div className="bx">{d.bug.steps}</div> : null]
          : ['warn', 'crit', 'Lo pasó al equipo', d.verdict?.kind === 'big' && d.verdict.reason ? <div className="bx">{d.verdict.reason}</div> : null];
    case 'interview':
      return (
        (
          {
            asked: ['', 'ronin', `Ronda ${e.round} de la entrevista`, null, true],
            answered: ['', 'person', `${who} respondió la ronda ${e.round}`, null, true],
            summary: ['', 'ronin', `Resumen para que ${who} lo confirme`, null, true],
            corrected: ['', 'person', `${who} corrigió el resumen`, null, true],
            confirmed: ['ok', 'ok', `${who} confirmó el resumen: pasa al equipo`, null, true],
            skipped: ['warn', 'person', `${who} lo envió al equipo sin terminar la entrevista`, null, true],
          } as Record<string, Shown>
        )[e.step] ?? ['', 'wait', 'Entrevista', null]
      );
    case 'dev-decided':
      // Another way (#739): back to ronin with the dev's approach.
      if (e.decision === 'redirect')
        return [
          'warn',
          'wait',
          `${e.by} decidió hacerlo de otra forma`,
          <>
            <span className="m">La propuesta se rehace desde este enfoque y {who} la ve antes de seguir</span>
            {e.approach ? <div className="bx">{e.approach}</div> : null}
          </>,
        ];
      return e.decision === 'decline'
        ? ['crit', 'crit', `${e.by} decidió no hacerlo`, d.devDecision?.reason ? <div className="bx">{d.devDecision.reason}</div> : null]
        : [
            'ok',
            'ok',
            `${e.by} lo aprobó ${e.decision === 'deploy' ? 'para desplegar' : 'con revisión'}`,
            <>
              <span className="m">
                {e.decision === 'deploy'
                  ? `${capital(w.change.the)} se aprueba a su nombre y se mergea con el CI en verde`
                  : `${w.change.the} espera la aprobación de un dev`}
              </span>
              {/* What they answered of «Antes de aprobar» (#413). */}
              {d.devDecision?.answers?.length ? (
                <div className="bx">
                  {d.devDecision.answers.map((a, i) => (
                    <p key={i}>
                      <b>{a.question}</b>
                      <br />
                      {a.answer}
                    </p>
                  ))}
                </div>
              ) : null}
              {d.devDecision?.note ? <div className="bx">{d.devDecision.note}</div> : null}
            </>,
          ];
    case 'direct':
      return ['ok', 'ok', `${e.by} eligió hacerlo directo, sin un spec`, null];
    // What the autonomy of its app and scope did with it (#739).
    case 'autonomy': {
      const title: Record<typeof e.step, string> = {
        alone: 'Se hizo sin un dev',
        shadow: 'En sombra',
        window: 'Espera a que alguien lo frene',
        approved: 'Aprobado: pasó los controles',
        fallback: 'Volvió a la revisión de un dev',
        stopped: 'Alguien lo frenó',
      };
      return [e.step === 'fallback' || e.step === 'stopped' ? 'warn' : 'ok', 'wait', title[e.step], e.text ? <span className="m">{e.text}</span> : null];
    }
    case 'deploy-skipped':
      return [
        'warn',
        'crit',
        `Quedó fuera del despliegue automático: no se aplica sobre ${e.base}`,
        <span className="m">
          {e.files.length ? `Choca en ${e.files.join(', ')}.` : ''}
          {e.needs.length ? ` Necesita ${e.needs.map((n) => `#${n}`).join(', ')}.` : ''} Se intenta otra vez en el próximo lote, o se despliega a mano.
        </span>,
      ];
    case 'team-message':
    case 'person-reply':
      return ['', 'mail', '', null, true];
    case 'pr-approved':
      return e.ok
        ? ['ok', 'ok', `Se aprobó ${pr(e.number)} a nombre de ${e.by}`, null, true]
        : [
            'warn',
            'crit',
            `No se pudo aprobar ${pr(e.number)} a nombre de ${e.by}`,
            <span className="m">Su sesión de GitHub ya no sirve: {w.change.the} espera que un dev lo apruebe.</span>,
          ];
    case 'priority':
      return [
        'warn',
        'person',
        `${who} lo marcó como prioritario`,
        d.priorityNote ? (
          <div className="bx">
            {impactLine(d.priorityNote)}. {d.priorityNote.reason}
          </div>
        ) : null,
      ];
    // Its reason is the team's message to the person, just above.
    case 'priority-removed':
      return ['', 'person', `${e.by} le quitó la prioridad`, null, true];
    case 'decided':
      return e.decision === 'approved' ? ['ok', 'ok', `${who} aprobó el prototipo`, null] : ['warn', 'person', `${who} no aprobó el prototipo`, null];
    // Turned off by the person in the portal (#461): not a failure.
    case 'mail':
      return e.muted
        ? ['', 'mail', `Sin correo a ${mailTo(d, e.to)}: lo tiene apagado`, <span className="m">{e.subject}</span>, true]
        : [
            e.ok ? 'mail' : 'crit',
            'mail',
            e.ok ? `Correo a ${mailTo(d, e.to)}` : `No salió el correo a ${mailTo(d, e.to)}`,
            <span className="m">{e.subject}</span>,
            e.ok,
          ];
    case 'issue':
      return ['ok', 'ok', e.team ? `Abrió el issue del equipo #${e.number}` : `Abrió el issue #${e.number}`, null];
    case 'work':
      return ['ok', 'ok', e.team ? `Abrió el issue del equipo ${e.key}` : `Abrió el issue ${e.key} y lo delegó`, null];
    case 'pr':
      return ['ok', 'ok', `Se abrió ${pr(e.number)}, con el auto-merge activado`, null];
    case 'pr-closed':
      return ['warn', 'crit', `${capital(pr(e.number))} se cerró sin merge`, null];
    case 'closed':
      return e.by
        ? ['', 'crit', `${e.by} cerró el pedido desde el tablero`, d.closeNote ? <div className="bx">{d.closeNote.text}</div> : null]
        : e.status === 'done'
          ? ['ok', 'ok', 'Se mergeó: sale en la próxima actualización', null]
          : e.status === 'resolved'
            ? ['ok', 'ok', 'El equipo cerró el issue como resuelto', null]
            : ['', 'crit', 'El equipo decidió no hacerlo por ahora', null];
    case 'cancelled':
      return ['', 'person', `${who} lo canceló`, null];
    case 'reminded':
      return ['', 'mail', `Recordatorio a ${who}: el pedido espera su respuesta`, null, true];
    case 'expired':
      return ['', 'wait', e.answered ? 'Se cerró solo: nadie escribió después de la respuesta' : `Se canceló solo: ${who} no respondió a tiempo`, null];
    case 'deploy':
      return e.state === 'deployed'
        ? ['ok', 'ok', `Salió en ${e.tag}${e.prerelease ? ' (pre-release)' : ''}`, null]
        : e.state === 'failed'
          ? ['crit', 'crit', `Falló el despliegue de ${e.tag}`, null]
          : ['run', 'run', `Entró en el release ${e.tag}${e.prerelease ? ' (pre-release)' : ''}`, null];
    default:
      return ['', 'wait', (e as { kind: string }).kind, null];
  }
}
