import { useState } from 'react';
import { useSession, useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { ApiError } from '@apps/dashboard/src/api.js';
import { ThreadMsg } from './ThreadMsg.js';
import { changeGoing, currentRound, proposedMessage, useChangeAction, usePrChanges, type ChangeAction, type ChangesView } from '../changes.js';

// What's done with the changes asked of a PR's companion (#898, part 6),
// once made: what became of the last action, and, for their owner, undoing
// the last, discarding them or sending them. At the foot of the list of
// what was asked of ronin in Archivos (#960) and of the panel of the
// Preview tab.

// What became of the last ones (sent, kept apart) shows for a while after.
const TOLD_MS = 30 * 60 * 1000;

const lastActionOf = (data: ChangesView | undefined) => data?.actions?.[0];
const actingOf = (data: ChangesView | undefined) => {
  const last = lastActionOf(data);

  return Boolean(last && (last.status === 'pending' || last.status === 'running'));
};
const toldOf = (data: ChangesView | undefined) => {
  const last = lastActionOf(data);

  return last?.status === 'done' && Date.now() - Date.parse(last.askedAt) < TOLD_MS ? last : null;
};

// Whether there's anything to say about the changes: some in the round, an
// action going, one that failed or one just done.
export function changesShown(data: ChangesView | undefined): boolean {
  return currentRound(data).length > 0 || actingOf(data) || Boolean(toldOf(data)) || lastActionOf(data)?.status === 'failed';
}

export function ChangeActions({ item, repo, can }: { item: string; repo: string; can: boolean }) {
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
  const lastAction = lastActionOf(data);
  const acting = actingOf(data);
  const going = round.some(changeGoing);
  const lastDone = done.at(-1);
  const told = toldOf(data);
  const off = sending || going || acting;

  const action = async (a: ChangeAction) => {
    if (sending) return;

    setSending(true);
    try {
      await act(a);
      setMessage(null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) shell.unauthorized(e.message);
      else shell.toast(`No se pudo: ${(e as Error).message}`);
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      {acting && lastAction && (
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
            <button type="button" className="btn-s" disabled={off} onClick={() => void action({ action: 'undo' })}>
              Deshacer el último
            </button>
          )}
          <button
            type="button"
            className="btn-s"
            disabled={off}
            onClick={() => {
              if (window.confirm(`¿Descartar ${done.length === 1 ? 'el cambio' : `los ${done.length} cambios`} sin enviar?`))
                void action({ action: 'discard' });
            }}
          >
            Descartar
          </button>
          <button type="button" className="btn-s primary" disabled={off} onClick={() => setMessage(proposedMessage(done))}>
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
    </>
  );
}
