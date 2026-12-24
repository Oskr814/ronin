import { usePopup } from '@apps/dashboard/src/lib/popup.js';
import { chooseChat, type ChatView } from '@apps/dashboard/src/lib/chat/api.js';
import { Menu } from './Menu.js';
import { Where } from './Where.js';

// The line under the chat's box (#1078), outside it and quiet: the page
// it's written from (Where.tsx), the agent connection (#1302), the model and its effort, the mode
// and how full its context is. Each opens its menu; Escape or a click
// outside closes it. What the person picks is their own session's: the API
// keeps it, and the next turn runs with it.

type Choice = Parameters<typeof chooseChat>[1];

const MODES = {
  ask: { title: 'Preguntar', says: 'Lee el código y responde. No toca la rama.' },
  change: { title: 'Cambiar', says: 'Hace commits en la rama, que ves antes de mandar.' },
};

// Where the context counts as almost full: the ring says it in text too.
const FULL = 75;

export function ChatMeta({
  item,
  view,
  onError,
  onAsk,
  onAgent,
  moving,
  moveError,
  showModels,
}: {
  item: string | null;
  view: ChatView;
  onError: (why: string | null) => void;
  onAsk: (what: 'compact' | 'fresh') => void;
  // Another agent connection (#1302): the box asks first when it doesn't go on with the session.
  // It says whether it moves at once: if not, the menu gives way to the question.
  onAgent: (agent: string) => boolean;
  // The agent it's moving to, until its models are read (#1354).
  moving: string | null;
  // Why it didn't move: the menu, still open, covers the box's error.
  moveError: string | null;
  // Goes up once it moved after asking: the menu opens again, on the new agent's models.
  showModels: number;
}) {
  const choose = async (choice: Choice) => {
    try {
      await chooseChat(item, choice);
      onError(null);
    } catch (e) {
      onError((e as Error).message);
    }
  };

  return (
    <div className="cmeta">
      <Where item={item} view={view} />
      <span className="sp" />
      <ModelMenu view={view} choose={choose} onAgent={onAgent} moving={moving} moveError={moveError} shows={showModels} />
      <ModeMenu view={view} choose={choose} />
      <ContextRing context={view.session.context} own={view.id ? view.options.context : { compact: false, clear: false }} onAsk={onAsk} />
    </div>
  );
}

// How a connection connects, as the menu says it under its name.
const HOW = { subscription: 'Suscripción', gateway: 'Gateway', account: 'Cuenta' } as const;

// The agent connection (#1302), the model and its effort, for this conversation.
// Choosing another agent leaves the menu open, to choose one of its models (#1354).
function ModelMenu({
  view,
  choose,
  onAgent,
  moving,
  moveError,
  shows,
}: {
  view: ChatView;
  choose: (c: Choice) => Promise<void>;
  onAgent: (agent: string) => boolean;
  moving: string | null;
  moveError: string | null;
  shows: number;
}) {
  const { models, agents = [] } = view.options;
  const { model, effort, agent } = view.session;
  const current = models.find((m) => m.id === model);
  const name = current?.label ?? (model || 'Predeterminado');
  const runs = agents.find((a) => a.id === agent);
  // Its name, only when there's another to choose.
  const who = agents.length > 1 && runs ? `${runs.name} · ` : '';
  if (!models.length && agents.length < 2)
    return (
      <span className="cmi" title="El modelo con el que responde">
        {name} {effort && <span className="ef">{effort}</span>}
      </span>
    );

  // Its own, though the connection doesn't use it any more (#1353): until another is chosen.
  const removed = models.find((m) => m.removed);
  const listed = (older: boolean, close: () => void) =>
    models
      .filter((m) => m !== removed && Boolean(m.older) === older)
      .map((m) => (
        <button
          key={m.id}
          type="button"
          role="menuitemradio"
          aria-checked={m.id === model}
          onClick={() => {
            close();
            if (m.id !== model) void choose({ model: m.id });
          }}
        >
          <b>{m.label}</b>
        </button>
      ));
  const older = models.some((m) => m !== removed && m.older);
  const chosen = moving ?? agent;
  const what = agents.length > 1 ? 'Agente, modelo y esfuerzo' : 'Modelo y esfuerzo';

  return (
    <Menu
      label={`${agents.length > 1 && runs ? `Agente: ${runs.name}, ` : ''}Modelo: ${name}${effort ? `, esfuerzo ${effort}` : ''}`}
      title={what}
      shows={shows}
      button={
        <>
          {who ? <span className="who">{who}</span> : null}
          {name} {effort && <span className="ef">{effort}</span>}
        </>
      }
    >
      {(close) => (
        <div className="cpop cmenu" role="menu" aria-label={what}>
          {agents.length > 1 ? (
            <>
              <h5>Agente</h5>
              {agents.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  role="menuitemradio"
                  className="conn"
                  aria-checked={a.id === chosen}
                  disabled={a.why !== null && a.id !== agent}
                  onClick={() => {
                    if (!moving && a.id !== agent && !onAgent(a.id)) close();
                  }}
                >
                  <b>{a.name}</b>
                  <small>{a.why ?? HOW[a.how]}</small>
                </button>
              ))}
            </>
          ) : null}
          {moveError && (
            <p className="d reading" role="alert">
              {moveError}
            </p>
          )}
          {removed && !moving ? (
            <>
              <h5>En esta conversación</h5>
              <button type="button" role="menuitemradio" aria-checked onClick={close}>
                <b>{removed.label}</b>
                <span className="d">Se quitó de la conexión. La conversación sigue con él hasta que elijas otro.</span>
              </button>
            </>
          ) : null}
          {models.length || moving ? <h5>Modelo</h5> : null}
          {moving && (
            <p className="d reading" role="status">
              Leyendo sus modelos…
            </p>
          )}
          {!moving && listed(false, close)}
          {!moving && older && <h5>Anteriores</h5>}
          {!moving && older && listed(true, close)}
          {!moving && Boolean(current?.efforts.length) && (
            <>
              <h5>Esfuerzo</h5>
              <div className="seg" role="group" aria-label="Esfuerzo">
                {current!.efforts.map((x) => (
                  <button key={x} type="button" aria-pressed={x === effort} onClick={() => x !== effort && void choose({ effort: x })}>
                    {x}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </Menu>
  );
}

function ModeMenu({ view, choose }: { view: ChatView; choose: (c: Choice) => Promise<void> }) {
  const { mode } = view.session;
  const { change } = view.options;
  const menu = (close: () => void) => (
    <div className="cpop cmenu" role="menu" aria-label="Qué puede tocar">
      {(['ask', 'change'] as const).map((k) => {
        const off = k === 'change' && !change.allowed;

        return (
          <button
            key={k}
            type="button"
            role="menuitemradio"
            aria-checked={mode === k}
            disabled={off}
            onClick={() => {
              close();
              if (k !== mode) void choose({ mode: k });
            }}
          >
            <b>{MODES[k].title}</b>
            <span className="d">
              {off
                ? (change.reason ?? 'Aquí solo responde.')
                : k === 'change' && view.branch
                  ? `Hace commits en la rama ${view.branch}, que ves antes de mandar.`
                  : MODES[k].says}
            </span>
          </button>
        );
      })}
    </div>
  );
  if (mode !== 'change')
    return (
      <Menu label="Modo: Preguntar" title="Qué puede tocar" button="Preguntar">
        {menu}
      </Menu>
    );

  return (
    <span className="mpill">
      <Menu label="Modo: Cambiar" title="Qué puede tocar" button="Cambiar">
        {menu}
      </Menu>
      <button type="button" className="x" aria-label="Volver a Preguntar" title="Volver a Preguntar" onClick={() => void choose({ mode: 'ask' })}>
        ×
      </button>
    </span>
  );
}

const thousands = (n: number) => `${Math.round(n / 1000)}k`;

// How full the session's context is: nothing while the agent doesn't say.
// Its panel compacts it, or starts a new one, when the session can.
function ContextRing({
  context,
  own,
  onAsk,
}: {
  context: ChatView['session']['context'];
  own: ChatView['options']['context'];
  onAsk: (what: 'compact' | 'fresh') => void;
}) {
  const pop = usePopup<HTMLSpanElement>();
  if (!context || context.window <= 0) return null;

  const used = Math.min(100, Math.max(0, Math.round((context.used / context.window) * 100)));
  const full = used >= FULL;
  const r = 7;
  const around = 2 * Math.PI * r;

  return (
    <span className="cmeta-m" ref={pop.ref}>
      <button
        type="button"
        className={`ctxring${full ? ' warn' : ''}`}
        aria-label={`Contexto: ${used} %`}
        aria-haspopup="dialog"
        aria-expanded={pop.open}
        onClick={pop.toggle}
      >
        <svg viewBox="0 0 18 18" aria-hidden="true">
          <circle cx="9" cy="9" r={r} className="bg" />
          <circle cx="9" cy="9" r={r} className="fg" strokeDasharray={`${(around * used) / 100} ${around}`} />
        </svg>
        {full && <span>{used} %</span>}
      </button>
      {pop.open && (
        <div className="cpop info" role="dialog" aria-label="Contexto">
          <div className="r">
            <b>Contexto</b>
            <span>
              {used} % · {thousands(context.used)} de {thousands(context.window)} tokens
            </span>
          </div>
          <div className="bar">
            <i style={{ width: `${used}%` }} />
          </div>
          <p className="d">
            {full
              ? 'Queda poco: al compactar, sigue con un resumen de lo anterior.'
              : 'Lo que lleva tu sesión. Cada persona tiene la suya sobre la misma conversación.'}
          </p>
          {own.clear && <p className="d">Limpiar no borra la conversación: sigue con lo que dicen el issue y su cambio.</p>}
          {(own.compact || own.clear) && (
            <div className="acts">
              {own.clear && (
                <button
                  type="button"
                  className="btn-s"
                  onClick={() => {
                    pop.toggle();
                    onAsk('fresh');
                  }}
                >
                  Limpiar contexto
                </button>
              )}
              {own.compact && (
                <button
                  type="button"
                  className={`btn-s${full ? ' primary' : ''}`}
                  onClick={() => {
                    pop.toggle();
                    onAsk('compact');
                  }}
                >
                  Compactar
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </span>
  );
}
