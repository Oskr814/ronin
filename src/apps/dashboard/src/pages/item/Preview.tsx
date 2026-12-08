import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { ItemCommand } from '@apps/dashboard/src/api.js';
import { enterUrl, startLive } from '@apps/dashboard/src/lib/live.js';
import { KeptChanges, LiveSession } from './LiveSession.js';
import { showRun, useMarkdown, useSession, useWords, type ItemView } from '@apps/dashboard/src/shell/hooks.js';
import { capital } from '@apps/dashboard/src/lib/words.js';
import { Live } from '@apps/dashboard/src/shell/Live.js';
import { commandsKey, itemCommands } from '@apps/dashboard/src/shell/state.js';
import { clock, Dot } from '@apps/dashboard/src/lib/runs.js';
import { isPreviewRun, PREVIEW_COMMANDS } from '@apps/dashboard/src/lib/item.js';
import { DAY_MS, dayMonth, hhmm } from '@apps/dashboard/src/lib/format.js';
import { leadIcon } from '@apps/dashboard/src/lib/lead-icon.js';
import { short } from '@ui/time.js';
import { commandName } from './Commands.js';
import { entryRun, FAILED, runEntries, runNames, runsOf, type Action } from './model.js';

// An item's Preview tab (#518): the preview of its PR, up or the last one,
// with who to log in as, what was prepared to try the PR and what happened
// to it. Its runs stay in the history; here, each opens its transcript.

const GOING = ['queued', 'running'];

// What it's going through, in a chip: the only thing on the tab that moves.
function stateOf(up: ItemView['item']['preview'], paused: boolean, last: ItemCommand | undefined): { cls: string; text: string; live?: boolean } {
  if (up?.updating) return { cls: 'run', text: 'actualizándose', live: true };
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
  // A live edit session (#752): the preview's URL goes through it, so the
  // chat comes along — to its owner to ask, to anyone else to watch.
  const live = up?.live;
  const href = live ? enterUrl(live.id) : up?.url;
  const [liveError, setLiveError] = useState('');
  const editLive = async () => {
    setLiveError('');
    await startLive(item.id).catch((error: unknown) => setLiveError(error instanceof Error ? error.message : 'No se pudo abrir la sesión.'));
  };
  // What ronin last said, when it failed: the error, and the log's tail.
  const failed = !up && last?.status === 'failed' ? (last.messages.at(-1)?.text ?? last.error) : null;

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
    </div>
  );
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
          </div>
        ) : (
          <div className="pvt-top">
            {head}
            {up && safe && (
              <div className="pvt-url">
                {up.preparing ? (
                  <>
                    <span className="url off">{host}</span>
                    <span className="m">la URL queda lista cuando estén los datos</span>
                  </>
                ) : (
                  <>
                    <a className="url" href={href} target="_blank" rel="noopener">
                      {host}
                    </a>
                    <Copy text={up.url} label="Copiar la URL" />
                    {can && !live && !up.updating && (
                      <button
                        className="btn-s primary pvt-open"
                        onClick={() => void editLive()}
                        title="Pides cambios sobre la preview y los ves enseguida; se aplican juntos al finalizar"
                      >
                        Editar en vivo ↗
                      </button>
                    )}
                  </>
                )}
              </div>
            )}
            {liveError && <p className="pvt-note bad">{liveError}</p>}
            {live && (
              <div className="pvt-live">
                <Dot cls={live.status === 'open' ? 'run' : 'live'} />
                <span>
                  Sesión en vivo de {live.owner}
                  {live.files > 0 ? ` · ${live.files} ${live.files === 1 ? 'archivo' : 'archivos'} sin guardar` : ''}. Quien abra la URL ve la aplicación con
                  esos cambios, <b>no como está {w.change.the}</b>. Mientras dura, la preview no se actualiza ni se baja por su hora.
                </span>
              </div>
            )}
            {up?.updating && <p className="pvt-note">Pasando al commit nuevo {w.change.of}. Mientras tanto responde con el anterior, en la misma URL.</p>}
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
      {live && <LiveSession v={v} id={live.id} />}
      {!live && up?.kept && <KeptChanges v={v} kept={up.kept} />}
      {up && !up.preparing && <Users users={d?.preview?.users} />}
      {up && <Data repo={item.repo} preview={d?.preview} preparing={Boolean(up.preparing)} />}
      <Story v={v} asked={asked} />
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

// Who to log in as: the password hidden until it's asked for.
function Users({ users }: { users: PreviewDetail['users'] | undefined }) {
  const [shown, setShown] = useState(false);
  if (!users?.length) return null;
  return (
    <section>
      <h2>Usuarios de prueba</h2>
      <div className="pvt-card">
        <table className="pvt-users">
          <thead>
            <tr>
              <th>Rol</th>
              <th>Usuario</th>
              <th>
                Contraseña{' '}
                <button className="link" onClick={() => setShown(!shown)}>
                  {shown ? 'ocultar' : 'mostrar'}
                </button>
              </th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.username}>
                <td>{u.role}</td>
                <td>
                  <span className="cell">
                    <span className="mono">{u.username}</span>
                    <Copy text={u.username} label={`Copiar el usuario de ${u.role}`} />
                  </span>
                </td>
                <td>
                  <span className="cell">
                    <span className={`mono${shown ? '' : ' masked'}`}>{shown ? u.password : '••••••••'}</span>
                    <Copy text={u.password} label={`Copiar la contraseña de ${u.role}`} />
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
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
  if (preparing) body = <p className="m">ronin está preparando los datos que piden los pasos de prueba {w.change.of}.</p>;
  else if (!data) return null;
  else if ('error' in data) body = <p className="warnl">No se pudieron preparar los datos ({data.error}): la aplicación tiene solo los seeds base.</p>;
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

// What happened to the PR's preview, newest first: what was asked of it and
// its runs, each opening its transcript.
function Story({ v, asked }: { v: ItemView; asked: ItemCommand[] }) {
  const { item } = v;
  const runs = runsOf(v);
  const entries = runEntries(runs).filter((entry) => isPreviewRun(runs[entry.idx[0]]));
  const linked = new Set(asked.flatMap((c) => (c.runId ? [c.runId] : [])));
  const at = (iso: string) => {
    const days = Math.floor((Date.now() - Date.parse(iso)) / DAY_MS);
    return days < 1 ? `hace ${short(Date.now() - Date.parse(iso))}` : `${dayMonth(iso)} ${hhmm(iso)}`;
  };
  const rows = [
    ...asked.map((c) => {
      const index = c.runId ? runs.findIndex((run) => run.runId === c.runId) : -1;
      const state = c.status === 'done' ? 'ok' : c.status === 'failed' ? 'error' : c.status === 'running' ? 'running' : 'open';
      const by = c.requestedBy === 'ronin' || c.kind === 'preview-update' ? 'ronin, por un push' : c.requestedBy;
      return {
        key: c.id,
        when: c.createdAt,
        state,
        title: commandName(c),
        sub: [`pedido por ${by}`, typeof c.args.text === 'string' && c.args.text ? `«${c.args.text}»` : null].filter(Boolean).join(' · '),
        index,
      };
    }),
    ...entries
      .filter((entry) => !entry.idx.some((i) => linked.has(runs[i].runId)))
      .map((entry) => {
        const run = entryRun(runs, entry);
        return {
          key: run.runId,
          when: run.startedAt,
          state: run.state,
          title: runNames.entryName(item, runs, entry),
          sub: FAILED.includes(run.state) && run.error ? run.error : '',
          index: entry.idx[0],
        };
      }),
  ].sort((a, b) => Date.parse(b.when) - Date.parse(a.when));
  if (!rows.length) return null;
  return (
    <section>
      <h2>Historia de esta preview</h2>
      <div className="pvt-card">
        <ol className="pvt-tl">
          {rows.map((r) => (
            <li key={r.key}>
              {/* What's going on spins on the card above, not here too (#519). */}
              <Dot cls={r.state === 'running' ? 'run' : r.state === 'open' ? 'pending' : FAILED.includes(r.state) ? 'crit' : 'ok'} />
              <span className="t">{r.title}</span>
              <span className="w">{r.state === 'running' ? 'en curso' : at(r.when)}</span>
              {r.sub && <span className="d">{r.sub}</span>}
              {r.index >= 0 && (
                <button className="link" onClick={() => showRun(item.id, r.index, 'tx')}>
                  {r.state === 'running' ? 'Ver en vivo →' : 'Ver transcripción →'}
                </button>
              )}
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
