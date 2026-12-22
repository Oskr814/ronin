import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { ItemCommand } from '@apps/dashboard/src/api.js';
import { enterUrl } from '@apps/dashboard/src/lib/live.js';
import { KeptChanges } from './KeptChanges.js';
import { ChangesPanel } from './files/components/ChangesPanel.js';
import { showRun, useMarkdown, useSession, useWords, type ItemView } from '@apps/dashboard/src/shell/hooks.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { Live } from '@apps/dashboard/src/shell/Live.js';
import { commandsKey, itemCommands } from '@apps/dashboard/src/shell/state.js';
import { clock, Dot } from '@apps/dashboard/src/lib/runs.js';
import { PREVIEW_COMMANDS } from '@apps/dashboard/src/lib/item.js';
import { leadIcon } from '@apps/dashboard/src/lib/lead-icon.js';
import { short } from '@ui/time.js';
import { Vars } from './components/Preview/Vars.js';
import { Problems } from './components/Preview/Problems.js';
import { Timings } from './components/Preview/Timings.js';
import { runsOf, type Action } from './model.js';

// An item's preview (#518), in the panel of its head's chip since #1082:
// the preview of its PR, up or the last one, with who to log in as and what
// was prepared to try the PR. Of its runs, the last one's transcript: live
// while it comes up, to see how it goes; the rest stay in Corridas.

const GOING = ['queued', 'running'];

// What it's going through, in a chip: the only thing on the tab that moves.
function stateOf(up: ItemView['item']['preview'], paused: boolean, last: ItemCommand | undefined): { cls: string; text: string; live?: boolean } {
  if (up?.preparing) return { cls: 'run', text: 'preparando los datos', live: true };
  if (up) return { cls: 'ok', text: 'lista' };
  if (last && GOING.includes(last.status))
    return { cls: 'run', text: last.kind === 'preview-stop' ? 'bajándose' : paused ? 'reanudándose' : 'levantándose', live: true };
  if (paused) return { cls: 'idle', text: 'pausada' };
  if (last?.status === 'failed') return { cls: 'crit', text: 'no se pudo' };
  return { cls: 'idle', text: 'abajo' };
}

// Why a preview was paused (#898), in the words of its note.
const PAUSED_BY = { ttl: 'se cumplió su tiempo', limit: 'otra preview necesitaba su lugar', restart: 'ronin se reinició' };
const pausedWhen = (at: string) => {
  const ago = short(Date.now() - Date.parse(at));
  return ago === 'recién' ? 'Pausada recién' : `Pausada hace ${ago}`;
};
const askedWhen = (at: string) => {
  const ago = short(Date.now() - Date.parse(at));
  return ago === 'recién' ? 'pedida recién' : `pedida hace ${ago}`;
};

export function Preview({ v, pick }: { v: ItemView; pick: (action: Action) => void }) {
  const session = useSession();
  const markdown = useMarkdown();
  const { item } = v;
  const w = useWords()(item.repo);
  const d = v.detail.data;
  // A paused preview (#898) keeps its data, not its URL: it's down until it comes back.
  const paused = item.preview?.paused ? item.preview : undefined;
  const up = paused ? undefined : item.preview;
  const { data: commands } = useQuery({ queryKey: commandsKey(item.id), queryFn: async () => itemCommands(item.id), enabled: false });
  const asked = (commands ?? []).filter((c) => PREVIEW_COMMANDS.includes(c.kind));
  const last = asked[0];
  const state = stateOf(up, Boolean(paused), last);
  const can = session.can(item.repo, 'acciones');
  const action = (id: string) => (can ? d?.actions?.find((a) => a.id === id) : undefined);
  const again = action('preview');
  const prNumber = up?.prNumber ?? paused?.prNumber ?? d?.preview?.prNumber ?? last?.number ?? undefined;
  const left = up?.expiresAt ? Date.parse(up.expiresAt) - Date.now() : null;
  const safe = up && /^https?:\/\//.test(up.url);
  const host = up?.url.replace(/^https?:\/\//, '');
  // Its chat (#752, #898): the preview's URL goes through it, so the chat
  // comes along — to ask for changes, for who can write; to watch, for
  // anyone else.
  const live = up?.live;
  const href = live ? enterUrl(live.id) : up?.url;
  // What ronin last said, when it failed: the error, and the log's tail.
  const failed = !up && last?.status === 'failed' ? (last.messages.at(-1)?.text ?? last.error) : null;
  // The last one asked: on its way, how long it's been and its run live; failed, its transcript.
  const going = last && GOING.includes(last.status) ? last : undefined;
  const runIndex = last?.runId && (going || failed) ? runsOf(v).findIndex((run) => run.runId === last.runId) : -1;

  const head = (
    <div className="pvt-l1">
      <span className={`chip ${state.cls}`}>
        {state.live && <Dot cls="live" />}
        {state.text}
      </span>
      {up ? (
        <span className="what">
          {up.appName} con {w.change.ref(up.prNumber)} en <span className="mono">{up.sha.slice(0, 7)}</span>
        </span>
      ) : prNumber !== undefined ? (
        <span className="what">Preview de {w.change.ref(prNumber)}</span>
      ) : null}
      {up?.startedAt && <span className="when">levantada hace {short(Date.now() - Date.parse(up.startedAt))}</span>}
      {!up && going && <span className="when">{askedWhen(going.createdAt)}</span>}
    </div>
  );
  const transcript =
    runIndex >= 0 ? (
      <button className="link pvt-run" onClick={() => showRun(item.id, runIndex, 'tx')}>
        {going ? 'Ver en vivo →' : 'Ver transcripción →'}
      </button>
    ) : null;

  return (
    <div className="pvt">
      <div className="pvt-card">
        {failed ? (
          <div className="pvt-top">
            {head}
            <div className="md pvt-err">
              {(() => {
                const lead = leadIcon(failed);
                return <div dangerouslySetInnerHTML={{ __html: markdown.html(lead.text, item.repo) }} />;
              })()}
            </div>
            {transcript}
          </div>
        ) : (
          <div className="pvt-top">
            {head}
            {up && safe && (
              <div className="pvt-url">
                <a className="url" href={href} target="_blank" rel="noopener">
                  {host}
                </a>
                <Copy text={up.url} label="Copiar la URL" />
              </div>
            )}
            {live && up && (
              <p className="pvt-note">
                Desde aquí, la URL abre la aplicación con el chat de ronin: {can ? 'pides un cambio y lo ves en segundos.' : 'ves lo que se pide.'} Con cambios
                sin enviar, muestra la aplicación con ellos, no como está {w.change.the}.
              </p>
            )}
            {up?.held && (
              <p className="pvt-note">
                No siguió al commit <span className="mono">{up.held.sha.slice(0, 7)}</span> {w.change.of} porque {up.held.reason}. Sigue arriba con sus datos;
                para dejarla al día, se puede levantar de cero desde Acciones.
              </p>
            )}
            {left !== null && (
              <div className="pvt-ttl">
                <span>Se pausa en</span>
                <div className="ttl">
                  <span style={{ width: `${Math.max(0, Math.min(100, (left / (60 * 60 * 1000)) * 100))}%` }} />
                </div>
                <Live className="mono" until={up!.expiresAt!} text={clock(left)} />
              </div>
            )}
            {paused?.paused && !GOING.includes(last?.status ?? '') && (
              <p className="pvt-note">
                {pausedWhen(paused.paused.at)}: {PAUSED_BY[paused.paused.by]}. Sus datos se guardan, y vuelve en el último commit {w.change.of}.
              </p>
            )}
            {going && !up && (
              <p className="pvt-note">
                {going.status === 'queued'
                  ? 'En cola: ronin la toma en un momento.'
                  : going.kind === 'preview-stop'
                    ? 'ronin la está bajando.'
                    : 'ronin está levantando la aplicación; la URL aparece aquí cuando responda.'}{' '}
                {transcript}
              </p>
            )}
            {!up && !paused && !GOING.includes(last?.status ?? '') && (
              <p className="pvt-note">
                {capital(w.change.the)} no tiene una preview arriba.
                {last?.kind === 'preview-stop' ? ` La bajó ${last.requestedBy} hace ${short(Date.now() - Date.parse(last.finishedAt ?? last.createdAt))}.` : ''}
              </p>
            )}
          </div>
        )}
        {/* Up, bringing it up again or down is in Acciones (#752); on its way
            up or down, the chip says so and there's nothing to ask. */}
        {again && !up && !state.live && (
          <div className="pvt-acts">
            <button className="btn-s primary" onClick={() => pick(again)}>
              {paused ? 'Reanudar la preview…' : 'Levantar la preview…'}
            </button>
          </div>
        )}
      </div>
      {up && <Problems repo={item.repo} sha={up.sha} check={d?.preview?.check} crashed={d?.preview?.crashed} />}
      {up?.kept && <KeptChanges v={v} kept={up.kept} />}
      {(up || paused) && <ChangesPanel item={item.id} repo={item.repo} can={can} />}
      {(up || paused) && can && <Vars v={v} last={(commands ?? []).find((c) => c.kind === 'preview-vars')} />}
      {up && <Users users={d?.preview?.users} />}
      {up && <Data repo={item.repo} preview={d?.preview} preparing={Boolean(up.preparing)} />}
      {(up || paused) && <Timings timings={d?.preview?.timings} />}
    </div>
  );
}

function Copy({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className={`icon-b${done ? ' done' : ''}`}
      title={label}
      aria-label={label}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        });
      }}
    >
      {done ? (
        '✓'
      ) : (
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <rect x="9" y="9" width="12" height="12" rx="2" />
          <path d="M5 15V5a2 2 0 0 1 2-2h10" />
        </svg>
      )}
    </button>
  );
}

type PreviewDetail = NonNullable<NonNullable<ItemView['detail']['data']>['preview']>;

// Who to log in as: the password hidden until it's asked for. A list, not
// a table: in the chip's panel each role takes its line, with its user and
// password side by side under it.
function Users({ users }: { users: PreviewDetail['users'] | undefined }) {
  const [shown, setShown] = useState(false);
  if (!users?.length) return null;

  return (
    <section>
      <h2 className="pvt-h">
        Usuarios de prueba
        <button className="link" onClick={() => setShown(!shown)}>
          {shown ? 'Ocultar contraseñas' : 'Mostrar contraseñas'}
        </button>
      </h2>
      <div className="pvt-card">
        <ul className="pvt-users">
          {users.map((u) => (
            <li key={u.username}>
              <span className="role">{u.role}</span>
              <span className="cell">
                <span className="mono">{u.username}</span>
                <Copy text={u.username} label={`Copiar el usuario de ${u.role}`} />
              </span>
              <span className="cell">
                <span className={`mono${shown ? '' : ' masked'}`}>{shown ? u.password : '••••••••'}</span>
                <Copy text={u.password} label={`Copiar la contraseña de ${u.role}`} />
              </span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

// What was prepared to try the PR with, and what couldn't be.
function Data({ repo, preview, preparing }: { repo: string; preview: PreviewDetail | undefined; preparing: boolean }) {
  const w = useWords()(repo);
  const data = preview?.data;
  const ask = preview?.args ? (
    <p className="ask">
      Pedido al levantarla: «{preview.args}», además de lo que piden los pasos de prueba {w.change.of}.
    </p>
  ) : null;
  let body;
  if (preparing)
    body = (
      <p className="m">
        {data && !('error' in data)
          ? 'ronin está ajustando los datos. Mientras tanto, la aplicación se abre con los que ya tenía.'
          : `ronin está preparando los datos que piden los pasos de prueba ${w.change.of}. Mientras tanto, la aplicación se abre con los seeds base.`}
      </p>
    );
  else if (!data) return null;
  else if ('error' in data) body = <p className="warnl">No se pudieron preparar los datos ({data.error}): la aplicación tiene solo los seeds base.</p>;
  else if (data.seedOnly)
    body = (
      <p className="m">
        Los pasos de prueba {w.change.of} piden solo los seeds base: no se prepararon datos. Si hace falta algo más, se pide en el chat de la preview o con
        Ajustar los datos de la preview, en Acciones.
      </p>
    );
  else if (!data.preparado.length && !data.noPreparado.length) {
    body = (
      <>
        <p className="m">No hizo falta preparar datos: {w.change.the} se prueba con los seeds base.</p>
        {data.base?.length ? (
          <ul>
            {data.base.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        ) : null}
      </>
    );
  } else {
    body = (
      <>
        {data.preparado.length > 0 && (
          <div>
            <h4>
              <Dot cls="ok" />
              Listos
            </h4>
            <ul>
              {data.preparado.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          </div>
        )}
        {data.noPreparado.length > 0 && (
          <div className="warnl">
            <h4>
              <Dot cls="warn" />
              Lo que no se pudo preparar
            </h4>
            <ul>
              {data.noPreparado.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          </div>
        )}
      </>
    );
  }
  return (
    <section>
      <h2>Datos para probar {w.change.the}</h2>
      <div className="pvt-card">
        <div className="pvt-data">
          {ask}
          {body}
        </div>
      </div>
    </section>
  );
}
