import { useState } from 'react';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { hhmm } from '@apps/dashboard/src/lib/format.js';
import { showDoc, useSession, useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { ThreadMsg } from './ThreadMsg.js';
import { ApiError } from '@apps/dashboard/src/api.js';
import { chooseCommit } from '../commits.js';
import { changeGoing, currentRound, proposedMessage, useChangeAction, usePrChanges, type ChangeAction, type PrChange } from '../changes.js';

// The changes asked of a PR's companion (#898, part 6), in Archivos and in
// the Preview tab: what was asked and what ronin did, each one a commit in
// the PR's workshop that the preview shows; and, for their owner, undoing
// the last, discarding them or sending them. They're asked on lines of a
// file (a «Cambio») or from the chat over the preview, not here: without
// changes, the panel isn't shown.

// The panel's id: the toolbar of Archivos takes to it.
export const CHANGES_PANEL = 'chg-panel';

// What became of the last ones (sent, kept apart) shows for a while after.
const TOLD_MS = 30 * 60 * 1000;

const STATUS: Partial<Record<PrChange['status'], string>> = {
  nothing: 'Sin cambios',
  undone: 'Deshecho',
};

// Archivos on that commit, from its top: from the Preview tab too.
function showCommit(item: string, sha: string): void {
  chooseCommit(item, sha);
  showDoc(item, 'files');
  const diffs = document.getElementById('fdiffs');
  if (diffs) diffs.scrollTop = 0;
}

// A change: what was asked, as a message of its own, and what ronin did.
function ChangeMsgs({ c, repo, item }: { c: PrChange; repo: string; item: string }) {
  const lines = c.path ? `${c.path}${c.from && c.to ? (c.from === c.to ? `:${c.to}` : `:${c.from}–${c.to}`) : ''}` : null;
  const made = [c.commitSha && `${c.files.length} ${c.files.length === 1 ? 'archivo' : 'archivos'}`, STATUS[c.status]].filter(Boolean).join(' · ');
  // Not sent yet, its commit opens in Archivos (#946).
  const sha = c.commitSha?.slice(0, 7);

  return (
    <>
      <ThreadMsg login={c.askedBy} at={c.askedAt}>
        <div className="md">
          <p>{c.request}</p>
        </div>
        {lines && <p className="m mono">{lines}</p>}
      </ThreadMsg>
      {changeGoing(c) ? (
        <ThreadMsg login={null} busy={c.status === 'pending' ? 'en cola…' : 'haciendo el cambio…'} />
      ) : (
        <ThreadMsg login={null}>
          {c.status === 'failed' ? <p className="bad">No se pudo hacer{c.error ? `: ${c.error}` : ''}.</p> : c.reply && <Md text={c.reply} repo={repo} />}
          {(sha || made) && (
            <p className="m">
              {sha && c.status === 'done' ? (
                <button type="button" className="link mono" title="Ver el commit" onClick={() => showCommit(item, c.commitSha!)}>
                  {sha}
                </button>
              ) : (
                sha && <span className="mono">{sha}</span>
              )}
              {sha && made && <span className="mono"> · </span>}
              {made && <span className="mono">{made}</span>}
            </p>
          )}
        </ThreadMsg>
      )}
    </>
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
    <details className="dthread chg-panel" id={CHANGES_PANEL} open aria-label="Cambios pedidos a ronin">
      <summary>
        <span>Cambios pedidos a ronin</span>
        {done.length > 0 && (
          <span className="n">
            {done.length} sin enviar {w.change.to}, ya en la preview
            {data?.keepsAt ? ` · si nadie los envía, a las ${hhmm(data.keepsAt)} pasan a una rama aparte` : ''}
          </span>
        )}
      </summary>
      {round.map((c) => (
        <ChangeMsgs key={c.id} c={c} repo={repo} item={item} />
      ))}
      {acting && (
        <ThreadMsg
          login={null}
          busy={
            lastAction.action === 'send'
              ? 'enviando…'
              : lastAction.action === 'discard'
                ? 'descartando…'
                : lastAction.action === 'undo'
                  ? 'deshaciendo…'
                  : 'guardando aparte…'
          }
        />
      )}
      {lastAction?.status === 'failed' && (
        <ThreadMsg login={null} at={lastAction.askedAt}>
          <p className="bad">{lastAction.error ?? 'No se pudo.'}</p>
        </ThreadMsg>
      )}
      {!round.length && told?.action === 'send' && told.result && (
        <ThreadMsg login={null} at={told.askedAt}>
          <p>
            Enviados {w.change.to}: <span className="mono">{told.result.slice(0, 7)}</span>.
          </p>
        </ThreadMsg>
      )}
      {!round.length && told?.action === 'keep' && (
        <ThreadMsg login={null} at={told.askedAt}>
          <p>Nadie los envió en una hora: quedaron en la rama {told.result}.</p>
        </ThreadMsg>
      )}
      {can && !mine && <p className="tnote m">Los cambios sin enviar son de {owner}: hasta que los envíe o los descarte, solo esa persona pide cambios.</p>}
      {can && owner === me && done.length > 0 && message === null && (
        <div className="tfoot">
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
    </details>
  );
}
