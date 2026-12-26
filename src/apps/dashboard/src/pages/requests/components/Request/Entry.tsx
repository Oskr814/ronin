import type { ReactNode } from 'react';
import { useWords } from '@apps/dashboard/src/shell/hooks.js';
import { hhmm, when } from '@apps/dashboard/src/lib/format.js';
import { RunCard, typeName } from '@apps/dashboard/src/lib/runs.js';
import { firstName, ICON, type Detail, type Entry } from '@apps/dashboard/src/pages/requests/model.js';
import { useActions } from './actions.js';
import { shownEvent } from './events.js';
import { Interview } from './Interview.js';
import { PrototypeLink } from './PrototypeLink.js';
import { Thumbs } from './Thumbs.js';

function Item({
  tone,
  icon,
  title,
  extra = null,
  time,
  small = false,
  children,
}: {
  tone: string;
  icon: string;
  title: string;
  extra?: ReactNode;
  time: string;
  small?: boolean;
  children?: ReactNode;
}) {
  return (
    <li className={`pd-ev ${tone} ${small ? 'small' : ''}`}>
      <span className="ic">{ICON[icon] ?? ICON.wait}</span>
      <div className="h">
        <b>{title}</b>
        {extra}
        <span className="tm" title={time ? when(time) : ''}>
          {time ? hhmm(time) : 'sin hora'}
        </span>
      </div>
      {children}
    </li>
  );
}

const RUN_DID: Record<string, string> = {
  'portal-prototype': 'Armó el prototipo',
  'portal-reproduce': 'Intentó reproducirlo',
  'portal-request': 'Se leyó',
  'portal-interview': 'Se leyeron sus respuestas',
};

export function EntryView({ d, e }: { d: Detail; e: Entry }) {
  const actions = useActions();
  const w = useWords()(d.repo);
  if (e.type === 'run')
    return (
      <Item tone="run" icon="run" title={RUN_DID[e.run.taskType] ?? typeName(e.run.taskType)} time={e.at}>
        <RunCard run={e.run} onOpen={actions.run} />
      </Item>
    );
  if (e.type === 'message') {
    const m = e.message;
    const long = m.text.length > 320;
    const tried = d.bug?.reproductions.find((t) => t.messageId === m.id);
    const title =
      m.from === 'team'
        ? `${m.by ?? 'El equipo'} le escribió a ${firstName(d.person)}`
        : m.to === 'team'
          ? `${d.person} le respondió al equipo`
          : m.answers
            ? `${d.person} respondió las preguntas`
            : m.confirmed
              ? `${d.person} confirmó el resumen`
              : m.skipped
                ? `${d.person} lo envió sin responder`
                : m.stopped
                  ? `${d.person} detuvo la respuesta`
                  : m.questions
                    ? 'Le dejó preguntas'
                    : m.understood
                      ? 'Le mostró lo que entendió'
                      : m.from === 'person'
                        ? e.first
                          ? `${d.person} abrió el pedido`
                          : `${d.person} escribió`
                        : e.prototype
                          ? `Le mostró el prototipo ${e.prototype}`
                          : tried
                            ? `Le contó lo que encontró (intento ${tried.round})`
                            : 'Le respondió';
    const side = m.from === 'person' ? 'person' : 'ronin';
    return (
      <Item
        tone={m.from === 'team' ? 'team' : side}
        icon={m.from === 'team' ? 'person' : side}
        title={title}
        extra={e.first ? <span className="m">{d.appName}</span> : null}
        time={e.at}
      >
        {m.text && (
          <div className={`bx ${m.from === 'ronin' ? 'r' : 'q'}`}>
            {long ? `${m.text.slice(0, 300)}…` : m.text}
            {long && (
              <>
                {' '}
                <button className="more" onClick={() => actions.tab('chat')}>
                  Ver completo
                </button>
              </>
            )}
          </div>
        )}
        <Interview m={m} />
        <Thumbs d={d} m={m} />
        {e.prototype && d.prototypes.find((p) => p.round === e.prototype)?.html ? (
          <PrototypeLink n={d.number} round={e.prototype} />
        ) : e.prototype && d.prototypes.find((p) => p.round === e.prototype)?.patch ? (
          <button className="more" onClick={() => actions.tab('team')}>
            Ver el borrador para el equipo →
          </button>
        ) : tried ? (
          <button className="more" onClick={() => actions.tab('repro')}>
            Ver la reproducción →
          </button>
        ) : null}
      </Item>
    );
  }
  // The team's messages and the person's answers are their messages, above.
  if (e.event.kind === 'team-message' || e.event.kind === 'person-reply') return null;
  const [tone, icon, title, extra, small] = shownEvent(d, e.event, w);
  return (
    <Item tone={tone} icon={icon} title={title} extra={small ? extra : null} time={e.at} small={small}>
      {small ? null : extra}
    </Item>
  );
}
