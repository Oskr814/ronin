import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { Card } from '@ui/components/conversation/Card.js';
import { Composer } from '@ui/components/conversation/Composer.js';
import { Conversation } from '@ui/components/conversation/Conversation.js';
import { Working } from '@ui/components/conversation/Working.js';
import { dayMonth } from '@apps/dashboard/src/lib/format.js';
import { IssueCard } from './components/IssueCard.js';
import { ShotCard } from './components/ShotCard.js';
import { cancelReport, closeReport, isNone, send, writeText } from './flow.js';
import { changing, type Report } from './state.js';

// Reporting an error, as a conversation in the chat's column: it isn't
// kept, and what's said here goes to nobody until the issue is sent.

const PRIVATE_REPORT = 'https://github.com/Oskr814/ronin/security/advisories/new';
const SAID = ['review', 'shot', 'done', 'cancelled'];

const Says = ({ children }: { children: ReactNode }) => (
  <div className="msg ai">
    <div className="body">
      <div className="md">{children}</div>
    </div>
  </div>
);

const Mine = ({ children }: { children: string }) => (
  <div className="msg mine">
    <div className="body">
      <div className="bubble">
        <div className="pre">{children}</div>
      </div>
    </div>
  </div>
);

const BOX: Partial<Record<Report['step'], { label: string; placeholder: string }>> = {
  write: { label: 'Qué pasa', placeholder: 'Lo que se ve y lo que se esperaba' },
  steps: { label: 'Cómo se reproduce', placeholder: 'Los pasos, uno por línea' },
  review: { label: 'Pedir un cambio', placeholder: 'Pedir un cambio en el issue' },
};

export function ReportChat({ r, scroller }: { r: Report; scroller: RefObject<HTMLDivElement | null> }) {
  const card = useRef<HTMLDivElement>(null);
  const box = r.step === 'review' && !r.byAgent ? undefined : BOX[r.step];
  // The card is read from its start: whole, it doesn't fit in a phone.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (r.step === 'review' && !r.changes.length && card.current) card.current.scrollIntoView?.({ block: 'start' });
    else el.scrollTop = el.scrollHeight;
  }, [r.step, r.changes, r.refused, scroller]);

  return (
    <Conversation
      label="Reportar un error"
      composer={
        box && (
          <Composer
            id="report-text"
            text={r.text}
            onText={(text) => writeText(r, text)}
            onSend={() => void send(r)}
            sendKey="ctrl-enter"
            label={box.label}
            placeholder={box.placeholder}
            canSend={Boolean(r.text.trim())}
            disabled={r.busy || changing(r)}
            maxLength={r.step === 'review' ? 4000 : 10_000}
          />
        )
      }
    >
      <Says>
        <p>¿Qué pasa? Cuenta lo que se ve y lo que se esperaba.</p>
        <p>
          Se publica en GitHub, a la vista de todos, y se revisa antes de enviar. Una vulnerabilidad se reporta{' '}
          <a href={PRIVATE_REPORT} target="_blank" rel="noopener">
            en privado
          </a>
          .
        </p>
      </Says>
      {r.said.what && <Mine>{r.said.what}</Mine>}
      {r.step === 'searching' && <Working steps={[]} since={r.since} phrases={['Buscando si ya se reportó']} />}
      <Similar r={r} />
      {r.step === 'reading' && <Working steps={[]} since={r.since} phrases={['Leyendo el código de la versión instalada']} />}
      {(r.step === 'steps' || r.said.steps) && (
        <Says>
          <p>¿Cómo se reproduce?</p>
        </Says>
      )}
      {r.said.steps && <Mine>{r.said.steps}</Mine>}
      {SAID.includes(r.step) && r.draft.steps && <Issue r={r} at={card} />}
      {r.step === 'shot' && (
        <>
          <Says>
            <p>
              ¿Agregar una captura? Ayuda a entender el error. Se pega en {r.sent?.number !== null ? 'un comentario del issue' : 'el formulario de GitHub'}, a
              la vista de todos: revísala antes.
            </p>
          </Says>
          <ShotCard r={r} />
        </>
      )}
      {r.step === 'done' && (
        <Says>
          <p>
            {r.sent?.number !== null
              ? 'Listo, gracias. Lo que se responda llega como aviso de GitHub.'
              : 'Falta enviarlo en GitHub, en la pestaña que se abrió.'}
          </p>
        </Says>
      )}
      {r.step === 'cancelled' && !r.draft.steps && (
        <Says>
          <p>No se envió nada. En el issue de la lista se puede seguir cómo va o comentar.</p>
        </Says>
      )}
      {(r.step === 'done' || r.step === 'cancelled') && (
        <div className="cv-acts">
          <button type="button" className="btn-s" onClick={closeReport}>
            Volver al chat
          </button>
        </div>
      )}
    </Conversation>
  );
}

function Similar({ r }: { r: Report }) {
  if (r.step === 'write' || r.step === 'searching') return null;
  if (!r.similar?.length)
    return (
      <Says>
        <p>{r.similar ? 'No hay issues parecidos.' : 'No se pudo revisar si ya se reportó.'}</p>
      </Says>
    );

  return (
    <>
      <Says>
        <p>Hay issues parecidos:</p>
        <ul>
          {r.similar.map((issue) => (
            <li key={issue.number}>
              <a href={issue.url} target="_blank" rel="noopener">
                {issue.title}
              </a>{' '}
              <span className="rep-when">
                #{issue.number}, {issue.open ? 'abierto' : 'cerrado'} el {dayMonth(issue.at)}
              </span>
            </li>
          ))}
        </ul>
        <p>¿Es alguno de estos?</p>
      </Says>
      {r.step === 'similar' && (
        <div className="cv-acts">
          <button type="button" className="btn-s primary" onClick={() => void isNone(r)}>
            No es ninguno
          </button>
          <button type="button" className="btn-s" onClick={() => cancelReport(r)}>
            Ya está reportado
          </button>
        </div>
      )}
      {r.none && <Mine>No es ninguno</Mine>}
      {r.step === 'cancelled' && !r.none && <Mine>Ya está reportado</Mine>}
    </>
  );
}

const LEFT = { logs: 'los logs', cause: 'la causa probable' };

function Issue({ r, at }: { r: Report; at: RefObject<HTMLDivElement | null> }) {
  if (r.step !== 'review')
    return (
      <Card title="Issue nuevo" className="done">
        <p>
          <b>{r.draft.title}</b>
        </p>
        {r.sent && r.sent.left.length > 0 && <p className="cv-warn">En el enlace no cabía todo: falta pegar {r.sent.left.map((l) => LEFT[l]).join(' y ')}.</p>}
        <span className="tot">
          {r.sent ? (
            <>
              {r.sent.number !== null ? `Issue #${r.sent.number} creado.` : 'Abierto en GitHub: falta enviarlo.'}{' '}
              <a href={r.sent.url} target="_blank" rel="noopener">
                Ver
              </a>
            </>
          ) : (
            'Cancelado: no se envió nada.'
          )}
        </span>
      </Card>
    );

  const byAccount = r.place?.account;

  return (
    <>
      <div ref={at}>
        <Says>
          {r.byAgent && <p>El issue se completó con lo que se ve en el código, sin reproducir el error: revisa sobre todo los pasos y la causa.</p>}
          <p>
            Esto es lo que se publica
            {byAccount ? (
              ' a tu nombre'
            ) : (
              <>
                . Sin una cuenta de GitHub en <b>Mis cuentas</b>, se termina de enviar allí
              </>
            )}
            . Se puede corregir en la tarjeta{r.byAgent && ' o pedir un cambio en un mensaje'}.
          </p>
        </Says>
      </div>
      {r.changes.map((c, i) => (
        <div className="rep-change" key={i}>
          <Mine>{c.ask}</Mine>
          {c.state === 'working' ? (
            <Working steps={[]} since={r.since} phrases={['Cambiando el issue']} />
          ) : (
            <Says>
              <p>{c.state === 'done' ? 'Listo, así queda.' : 'No se pudo hacer el cambio. Se puede corregir en la tarjeta.'}</p>
            </Says>
          )}
        </div>
      ))}
      <IssueCard r={r} />
    </>
  );
}
