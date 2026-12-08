import { useState } from 'react';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { hhmm } from '@apps/dashboard/src/lib/format.js';
import { useSession, useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { ApiError } from '@apps/dashboard/src/api.js';
import { changeGoing, currentRound, proposedMessage, useChangeAction, usePrChanges, type ChangeAction, type PrChange } from '../changes.js';

// The changes asked of a PR's companion (#898, part 6), in Archivos and in
// the Preview tab: what was asked and what ronin did, each one a commit in
// the PR's workshop that the preview shows; and, for their owner, undoing
// the last, discarding them or sending them. They're asked on lines of a
// file (a «Cambio») or from the chat over the preview, not here: without
// changes, the panel isn't shown.

// What became of the last ones (sent, kept apart) shows for a while after.
const TOLD_MS = 30 * 60 * 1000;

const STATUS: Partial<Record<PrChange['status'], string>> = {
  nothing: 'Sin cambios',
  undone: 'Deshecho',
};

function ChangeRow({ c, repo }: { c: PrChange; repo: string }) {
  const lines = c.path ? `${c.path}${c.from && c.to ? (c.from === c.to ? `:${c.to}` : `:${c.from}–${c.to}`) : ''}` : null;

  return (
    <li className={`chg chg-${c.status}`} data-change={c.id}>
      <p className="txt">
        <b>{c.askedBy}:</b> {c.request}
        {lines && <span className="m mono"> · {lines}</span>}
      </p>
      {changeGoing(c) ? (
        <p className="m">
          <span className="dot live" aria-hidden="true" />
          {c.status === 'pending' ? 'En cola…' : 'ronin está haciendo el cambio…'}
        </p>
      ) : c.status === 'failed' ? (
        <p className="bad">No se pudo hacer{c.error ? `: ${c.error}` : ''}.</p>
      ) : (
        <>
          {c.reply && <Md text={c.reply} repo={repo} />}
          {(c.commitSha || STATUS[c.status]) && (
            <p className="m">
              {c.commitSha && (
                <>
                  <span className="mono">{c.commitSha.slice(0, 7)}</span> · {c.files.length} {c.files.length === 1 ? 'archivo' : 'archivos'}
                </>
              )}
              {STATUS[c.status] && ` · ${STATUS[c.status]}`}
            </p>
          )}
        </>
      )}
    </li>
  );
}

export function ChangesPanel({ item, repo, can }: { item: string; repo: string; can: boolean }) {
  const shell = useShell();
  const me = useSession().me;
  const w = useWords()(repo);
  const { data } = usePrChanges(item, true);
  const act = useChangeAction(item);
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [squash, setSquash] = useState(true);

  const round = currentRound(data);
  const done = round.filter((c) => c.status === 'done');
  const owner = data?.owner ?? null;
  const mine = !owner || owner === me;
  const lastAction = data?.actions?.[0];
  const acting = lastAction && (lastAction.status === 'pending' || lastAction.status === 'running');
  const going = round.some(changeGoing);
  const lastDone = done.at(-1);

  const run = async (fn: () => Promise<void>, failed: string) => {
    if (sending) return;

    setSending(true);
    try {
      await fn();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) shell.unauthorized(e.message);
      else shell.toast(`${failed}: ${(e as Error).message}`);
    } finally {
      setSending(false);
    }
  };
  const action = (a: ChangeAction) =>
    run(async () => {
      await act(a);
      setMessage(null);
    }, 'No se pudo');

  const told = lastAction?.status === 'done' && Date.now() - Date.parse(lastAction.askedAt) < TOLD_MS ? lastAction : null;
  if (!round.length && !acting && !told && lastAction?.status !== 'failed') return null;

  return (
    <section className="chg-panel" aria-label="Cambios pedidos a ronin">
      <div className="chg-head">
        <b>Cambios pedidos a ronin</b>
        {done.length > 0 && (
          <span className="m">
            {done.length} sin enviar {w.change.to}, ya en la preview
            {data?.keepsAt ? ` · si nadie los envía, a las ${hhmm(data.keepsAt)} pasan a una rama aparte` : ''}
          </span>
        )}
      </div>
      {round.length > 0 && (
        <ul className="chg-list">
          {round.map((c) => (
            <ChangeRow key={c.id} c={c} repo={repo} />
          ))}
        </ul>
      )}
      {lastAction?.status === 'failed' && <p className="bad">{lastAction.error ?? 'No se pudo.'}</p>}
      {acting && (
        <p className="m">
          <span className="dot live" aria-hidden="true" />
          {lastAction.action === 'send'
            ? 'Enviando…'
            : lastAction.action === 'discard'
              ? 'Descartando…'
              : lastAction.action === 'undo'
                ? 'Deshaciendo…'
                : 'Guardando aparte…'}
        </p>
      )}
      {!round.length && told?.action === 'send' && told.result && (
        <p className="m">
          Enviados {w.change.to}: <span className="mono">{told.result.slice(0, 7)}</span>.
        </p>
      )}
      {!round.length && told?.action === 'keep' && <p className="m">Nadie los envió en una hora: quedaron en la rama {told.result}.</p>}
      {can && !mine && <p className="m">Los cambios sin enviar son de {owner}: hasta que los envíe o los descarte, solo esa persona pide cambios.</p>}
      {can && owner === me && done.length > 0 && message === null && (
        <div className="row">
          {lastDone?.askedBy === me && (
            <button type="button" className="btn-s" disabled={sending || going || Boolean(acting)} onClick={() => void action({ action: 'undo' })}>
              Deshacer el último
            </button>
          )}
          <button
            type="button"
            className="btn-s"
            disabled={sending || going || Boolean(acting)}
            onClick={() => {
              if (window.confirm(`¿Descartar ${done.length === 1 ? 'el cambio' : `los ${done.length} cambios`} sin enviar?`))
                void action({ action: 'discard' });
            }}
          >
            Descartar
          </button>
          <button type="button" className="btn-s primary" disabled={sending || going || Boolean(acting)} onClick={() => setMessage(proposedMessage(done))}>
            Enviar…
          </button>
        </div>
      )}
      {message !== null && (
        // The same box as a comment's: its text, and its buttons below.
        <div className="dcomp chg-send">
          {squash ? (
            <textarea value={message} rows={3} aria-label="Mensaje del commit" placeholder="Mensaje del commit" onChange={(e) => setMessage(e.target.value)} />
          ) : (
            <p className="m">Van los {done.length} commits como están, uno por pedido.</p>
          )}
          <div className="dfoot">
            <label>
              <input type="checkbox" checked={squash} onChange={(e) => setSquash(e.target.checked)} /> Un solo commit
            </label>
            <button type="button" className="btn-s" onClick={() => setMessage(null)}>
              Cancelar
            </button>
            <button
              type="button"
              className="btn-s primary"
              disabled={sending || (squash && !message.trim())}
              onClick={() => void action({ action: 'send', message, squash })}
            >
              Enviar {w.change.to}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
