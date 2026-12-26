import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { client, ended, ok, type Detail, type Me } from '../api.js';
import { MenuButton } from '../components/MenuButton.js';
import { useBusy } from '../lib/busy.js';
import { Composer, useDraft } from '../components/Composer.js';
import { InterviewForm, missing, openQuestions, payload, progress, type Answers } from '../components/Interview.js';
import { Chip } from '../components/Chip.js';
import { NO_PRIORITY, PriorityOption, priorityPayload, priorityProblem, type PriorityDraft } from '@ui/components/Priority.js';
import { CLOSED, EXPIRED, TEAM_HELD, TEAM_POLL_MS, WORKING } from '../lib/text.js';
import { Confirm } from './components/RequestView/Confirm.js';
import { Decision } from './components/RequestView/Decision.js';
import { Thread } from './components/RequestView/Thread.js';
import { Understood } from './components/RequestView/Understood.js';
import { useThreadScroll } from './components/RequestView/useThreadScroll.js';
import { Working } from './components/RequestView/Working.js';

const POLL_MS = 2000;

// One request: its conversation and, under it, what the person can do now —
// answer, answer the interview, confirm the summary, decide on the
// prototype, cancel — or why there's nothing to do.
export function RequestView({
  n,
  me,
  onMenu,
  onZoom,
  onMissing,
}: {
  n: number;
  me: Me;
  onMenu: () => void;
  onZoom: (src: string) => void;
  onMissing: (why: string) => void;
}) {
  const queryClient = useQueryClient();
  const params = { param: { n: String(n) } };
  // While ronin reads it or draws its prototype, it's asked again every few
  // seconds, and right away when the person comes back to the tab.
  const query = useQuery({
    queryKey: ['request', n],
    queryFn: () => ok(client.requests[':n'].$get(params)),
    refetchInterval: (q) =>
      q.state.data && WORKING[q.state.data.status] ? POLL_MS : q.state.data && TEAM_HELD.includes(q.state.data.status) ? TEAM_POLL_MS : false,
    refetchOnWindowFocus: (q) => Boolean(q.state.data && WORKING[q.state.data.status]),
  });
  const d = query.data;

  // A request that isn't there (or not the person's): back to a new one, saying why.
  useEffect(() => {
    if (query.error && !ended(query.error)) onMissing(query.error.message);
  }, [query.error, onMissing]);

  // The list follows the request's status and its messages.
  const shape = d ? `${d.status}:${d.messages.length}` : '';
  const seen = useRef(shape);
  useEffect(() => {
    if (!shape || seen.current === shape) return;
    seen.current = shape;
    void queryClient.invalidateQueries({ queryKey: ['requests'] });
  }, [shape, queryClient]);

  const draft = useDraft();
  const [answers, setAnswers] = useState<Answers>({});
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deciding, setDeciding] = useState<'aprobar' | 'rechazar' | null>(null);
  const [note, setNote] = useState('');
  const [priority, setPriority] = useState<PriorityDraft>(NO_PRIORITY);
  const [cancelling, setCancelling] = useState(false);
  const [skipping, setSkipping] = useState(false);
  const [correcting, setCorrecting] = useState(false);
  useBusy(sending || Object.keys(answers).length > 0);

  // Each change: the request as it is after it, and the list too.
  const act = async (change: () => Promise<Detail | null>, after: () => void = () => {}) => {
    if (sending) return;
    setSending(true);
    setError(null);
    try {
      const next = await change();
      if (next) {
        queryClient.setQueryData(['request', n], next);
        await queryClient.invalidateQueries({ queryKey: ['requests'] });
        after();
      }
    } catch (e) {
      if (!ended(e)) setError((e as Error).message);
    }
    setSending(false);
  };

  const send = () => {
    if (!d) return;
    const text = draft.text.trim();
    if (d.status === 'interviewing') {
      const qs = openQuestions(d);
      const lacking = missing(qs, answers);
      if (lacking) {
        setError(`Te falta responder: «${lacking.text}». Si no sabes, marca «No sé».`);
        return;
      }
      return act(
        () => ok(client.requests[':n'].interview.$post({ ...params, json: { answers: payload(qs, answers), note: text, images: draft.pending } })),
        () => {
          draft.clear();
          setAnswers({});
        },
      );
    }
    if (!text && !draft.pending.length) return;
    if (d.status === 'confirming' && correcting) {
      return act(
        () => ok(client.requests[':n'].understood.$post({ ...params, json: { ok: false, text, images: draft.pending } })),
        () => {
          draft.clear();
          setCorrecting(false);
        },
      );
    }
    return act(() => ok(client.requests[':n'].messages.$post({ ...params, json: { text, images: draft.pending } })), draft.clear);
  };

  const { thread, atBottom, imageLoaded, below, setBelow, said, toBottom } = useThreadScroll(d, n, skipping);

  if (!d)
    return (
      <>
        <div className="top">
          <MenuButton onClick={onMenu} />
          <h2>Cargando…</h2>
        </div>
        <div className="content" />
      </>
    );

  const composer = (props: { placeholder: string; label: string; note?: string; above?: ReactNode; focus?: boolean }) => (
    <Composer draft={draft} sending={sending} error={error} onSend={() => void send()} onError={setError} {...props} />
  );

  let foot: ReactNode;
  if (cancelling) {
    foot = (
      <Confirm
        title="¿Cancelar este pedido?"
        error={error}
        sending={sending}
        busyLabel="Cancelando…"
        label="Sí, cancelar"
        onBack={() => {
          setCancelling(false);
          setError(null);
        }}
        onGo={() =>
          void act(
            () => ok(client.requests[':n'].cancel.$post(params)),
            () => setCancelling(false),
          )
        }
      >
        <p>
          {d.status === 'big' || d.status === 'awaiting-dev' ? 'El equipo de desarrollo deja de tenerlo pendiente.' : 'ronin deja de trabajar en él.'} No se
          puede deshacer, pero puedes enviar uno nuevo cuando quieras.
        </p>
      </Confirm>
    );
  } else if (d.status === 'proposed') {
    foot = deciding ? (
      <Confirm
        title={deciding === 'aprobar' ? `¿Apruebas ${d.worded ? 'esta propuesta' : 'este prototipo'}?` : '¿Se lo pasamos al equipo?'}
        error={error}
        sending={sending}
        busyLabel="Enviando…"
        label={deciding === 'aprobar' ? (priority.on ? 'Aprobar como prioritario' : 'Sí, aprobar') : 'Pasar al equipo'}
        onBack={() => {
          setDeciding(null);
          setError(null);
          setPriority(NO_PRIORITY);
        }}
        onGo={() => {
          const marked = deciding === 'aprobar' ? priorityPayload(priority) : undefined;
          const problem = deciding === 'aprobar' ? priorityProblem(priority) : null;
          if (problem) return setError(problem);
          return void act(
            () =>
              ok(client.requests[':n'].decision.$post({ ...params, json: { decision: deciding, text: note.trim(), ...(marked ? { priority: marked } : {}) } })),
            () => {
              setDeciding(null);
              setPriority(NO_PRIORITY);
              if (marked) void queryClient.invalidateQueries({ queryKey: ['me'] });
            },
          );
        }}
      >
        <p>
          {deciding === 'aprobar'
            ? `El equipo de desarrollo hará el cambio tal como ${d.worded ? 'lo describe la propuesta' : 'lo ves'}.`
            : `El equipo de desarrollo verá tu pedido, lo que conversamos y ${d.worded ? 'la propuesta' : 'el prototipo'}.`}
        </p>
        {deciding === 'aprobar' && (
          <PriorityOption
            me={me}
            value={priority}
            onChange={(next) => {
              setPriority(next);
              setError(null);
            }}
          />
        )}
        {deciding === 'rechazar' && (
          <textarea
            id="note"
            rows={2}
            maxLength={4000}
            placeholder="¿Qué no te convenció? (opcional)"
            autoFocus
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        )}
      </Confirm>
    ) : (
      <Decision
        d={d}
        composer={composer}
        onDecide={(how) => {
          setDeciding(how);
          setError(null);
        }}
      />
    );
  } else if (d.status === 'interviewing') {
    if (skipping) {
      foot = (
        <Confirm
          title="¿Enviarlo al equipo sin responder?"
          error={error}
          sending={sending}
          busyLabel="Enviando…"
          label="Enviar sin responder"
          backLabel="Volver a las preguntas"
          onBack={() => {
            setSkipping(false);
            setError(null);
          }}
          onGo={() =>
            void act(
              () => ok(client.requests[':n'].skip.$post(params)),
              () => {
                setSkipping(false);
                setAnswers({});
              },
            )
          }
        >
          <p>El equipo verá tu pedido tal como lo escribiste. Si les falta algo, te lo preguntan después y puede tardar más.</p>
        </Confirm>
      );
    } else {
      const [done, total] = progress(openQuestions(d), answers);
      foot = composer({
        placeholder: '¿Algo más que el equipo deba saber? (opcional)',
        label: 'Enviar respuestas',
        note: 'Si no sabes alguna, marca «No sé»: lo decide el equipo',
        above: (
          <div className="iv-f">
            <span className="prog">
              <b>{done}</b> de {total} respondidas
              <i className="bar" aria-hidden="true">
                <i style={{ width: `${total ? (100 * done) / total : 100}%` }} />
              </i>
            </span>
            <button
              className="btn ghost"
              onClick={() => {
                setSkipping(true);
                setError(null);
              }}
            >
              Enviar sin responder
            </button>
          </div>
        ),
      });
    }
  } else if (d.status === 'confirming') {
    foot = correcting ? (
      composer({
        placeholder: '¿Qué entendí mal o qué falta?',
        label: 'Enviar corrección',
        note: 'ronin corrige el resumen y te lo muestra de nuevo',
        focus: true,
        above: (
          <div className="iv-f">
            <span className="prog">Corregir el resumen</span>
            <button
              className="btn ghost"
              onClick={() => {
                setCorrecting(false);
                setError(null);
              }}
            >
              Volver
            </button>
          </div>
        ),
      })
    ) : (
      <Understood
        d={d}
        error={error}
        sending={sending}
        onCorrect={() => {
          setCorrecting(true);
          setError(null);
        }}
        onOk={() => void act(() => ok(client.requests[':n'].understood.$post({ ...params, json: { ok: true } })))}
      />
    );
  } else if (d.replyToTeam) {
    // The team wrote (#353): the answer is theirs, ronin doesn't read it.
    foot = composer({ placeholder: 'Respóndele al equipo de desarrollo…', label: 'Enviar al equipo', note: 'Lo lee el equipo de desarrollo' });
  } else if (d.status === 'asking' || d.status === 'answered') {
    foot = composer({ placeholder: d.status === 'asking' ? 'Responde a ronin…' : 'Escríbele a ronin si necesitas algo más…', label: 'Enviar' });
  } else {
    foot = <div className="closed-bar">{(d.expired && EXPIRED[d.expired]) ?? CLOSED[d.status] ?? ''}</div>;
  }

  return (
    <>
      <div className="top">
        <MenuButton onClick={onMenu} />
        <h2>{d.title}</h2>
        <span className="proj-l">
          {d.appName} · P-{d.number}
        </span>
        {d.prioritized && <span className="chip prio">Prioritario</span>}
        <Chip status={d.status} />
        {d.cancellable && !cancelling && (
          <button
            className="btn cancel-btn"
            onClick={() => {
              setCancelling(true);
              setDeciding(null);
              setError(null);
            }}
          >
            Cancelar<span className="wide"> pedido</span>
          </button>
        )}
      </div>
      <div
        className="content"
        id="thread"
        ref={thread}
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          if (atBottom.current && below) setBelow(false);
        }}
      >
        <div className="content-in thread">
          <Thread d={d} me={me} onZoom={onZoom} onImage={imageLoaded} />
          {d.status === 'interviewing' && !skipping && (
            <InterviewForm
              d={d}
              answers={answers}
              onAnswer={(id, a) => {
                setError(null);
                setAnswers({ ...answers, [id]: a });
              }}
            />
          )}
          <Working d={d} />
        </div>
      </div>
      {below && (
        <div className="newmsg-w">
          <button className="newmsg" onClick={toBottom}>
            Mensaje nuevo ↓
          </button>
        </div>
      )}
      <div className="sr" aria-live="polite">
        {said}
      </div>
      {foot}
    </>
  );
}
