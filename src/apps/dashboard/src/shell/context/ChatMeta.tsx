import type { ReactNode } from 'react';
import { usePopup } from '@apps/dashboard/src/lib/popup.js';
import { repoShort } from '@apps/dashboard/src/lib/format.js';
import { chooseChat, type ChatView } from '@apps/dashboard/src/lib/chat/api.js';

// The line under the chat's box (#1078), outside it and quiet: where ronin
// is (the repository, or the branch), the model and its effort, the mode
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

const ICONS = {
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  branch: 'M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9',
};

const Icon = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d={d} />
  </svg>
);

export function ChatMeta({
  item,
  view,
  onError,
  onAsk,
}: {
  item: string | null;
  view: ChatView;
  onError: (why: string | null) => void;
  onAsk: (what: 'compact' | 'fresh') => void;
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
      <Where view={view} />
      <span className="sp" />
      <ModelMenu view={view} choose={choose} />
      <ModeMenu view={view} choose={choose} />
      <ContextRing context={view.session.context} own={view.id ? view.options.context : { compact: false, clear: false }} onAsk={onAsk} />
    </div>
  );
}

function Where({ view }: { view: ChatView }) {
  if (view.branch)
    return (
      <span className="cmi" title={`La rama en la que lee ronin: ${view.branch}`}>
        <Icon d={ICONS.branch} />
        <span className="t">{view.branch}</span>
      </span>
    );
  if (!view.repo) return null;

  return (
    <span className="cmi" title={`El repositorio en el que lee ronin: ${view.repo}`}>
      <Icon d={ICONS.folder} />
      <span className="t">{repoShort(view.repo)}</span>
    </span>
  );
}

// A button of the line, with its menu above it.
function Menu({ label, title, button, children }: { label: string; title: string; button: ReactNode; children: (close: () => void) => ReactNode }) {
  const pop = usePopup<HTMLSpanElement>();

  return (
    <span className="cmeta-m" ref={pop.ref}>
      <button type="button" className="cmi cbtn" title={title} aria-label={label} aria-haspopup="menu" aria-expanded={pop.open} onClick={pop.toggle}>
        {button}
      </button>
      {pop.open && children(pop.toggle)}
    </span>
  );
}

function ModelMenu({ view, choose }: { view: ChatView; choose: (c: Choice) => Promise<void> }) {
  const { models } = view.options;
  const { model, effort } = view.session;
  const current = models.find((m) => m.id === model);
  const name = current?.label ?? (model || 'Predeterminado');
  if (!models.length)
    return (
      <span className="cmi" title="El modelo con el que responde ronin">
        {name} {effort && <span className="ef">{effort}</span>}
      </span>
    );

  const listed = (older: boolean, close: () => void) =>
    models
      .filter((m) => Boolean(m.older) === older)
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
  const older = models.some((m) => m.older);

  return (
    <Menu
      label={`Modelo: ${name}${effort ? `, esfuerzo ${effort}` : ''}`}
      title="Modelo y esfuerzo"
      button={
        <>
          {name} {effort && <span className="ef">{effort}</span>}
        </>
      }
    >
      {(close) => (
        <div className="cpop cmenu" role="menu" aria-label="Modelo y esfuerzo">
          <h5>Modelo</h5>
          {listed(false, close)}
          {older && <h5>Anteriores</h5>}
          {older && listed(true, close)}
          {Boolean(current?.efforts.length) && (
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
    <div className="cpop cmenu" role="menu" aria-label="Qué puede tocar ronin">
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
                ? (change.reason ?? 'Aquí ronin solo responde.')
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
      <Menu label="Modo: Preguntar" title="Qué puede tocar ronin" button="Preguntar">
        {menu}
      </Menu>
    );

  return (
    <span className="mpill">
      <Menu label="Modo: Cambiar" title="Qué puede tocar ronin" button="Cambiar">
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
              ? 'Queda poco: al compactar, ronin sigue con un resumen de lo anterior.'
              : 'Lo que lleva tu sesión con ronin. Cada persona tiene la suya sobre la misma conversación.'}
          </p>
          {own.clear && <p className="d">Limpiar no borra la conversación: ronin sigue con lo que dicen el issue y su cambio.</p>}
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
