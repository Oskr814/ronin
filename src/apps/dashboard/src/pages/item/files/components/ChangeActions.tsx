import { useState } from 'react';
import { useSession, useShell, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { ApiError } from '@apps/dashboard/src/api.js';
import { ThreadMsg } from './ThreadMsg.js';
import { changeGoing, currentRound, keptCount, useChangeAction, usePrChanges, type ChangeAction, type ChangesView } from '../changes.js';
import { SendBox } from './SendBox.js';
import { MoreActions } from '@apps/dashboard/src/lib/MoreActions.js';

// What's done with the changes asked of a PR's companion (#898, part 6),
// once made: what became of the last action, and, for their owner, undoing
// the last, discarding them or sending them. Kept apart by ronin (#1028),
// they show until their owner brings them back, drops them or asks them
// again. At the foot of the list of what was asked of ronin in Archivos
// (#960) and of the preview's panel (#1082).

// What became of the last ones sent shows for a while after.
const TOLD_MS = 30 * 60 * 1000;

const BUSY: Record<string, string> = {
  send: 'enviando…',
  discard: 'descartando…',
  undo: 'deshaciendo…',
  keep: 'apartando…',
  bring: 'trayéndolos de vuelta…',
  drop: 'descartando…',
  redo: 'pidiéndolos de nuevo…',
};

const lastActionOf = (data: ChangesView | undefined) => data?.actions?.[0];
const actingOf = (data: ChangesView | undefined) => {
  const last = lastActionOf(data);

  return Boolean(last && (last.status === 'pending' || last.status === 'running'));
};
const toldOf = (data: ChangesView | undefined) => {
  const last = lastActionOf(data);

  return last?.status === 'done' && last.action === 'send' && Date.now() - Date.parse(last.askedAt) < TOLD_MS ? last : null;
};

// Whether there's anything to say about the changes: some in the round or
// kept apart, an action going, one that failed or one just done.
export function changesShown(data: ChangesView | undefined): boolean {
  return currentRound(data).length > 0 || keptCount(data) > 0 || actingOf(data) || Boolean(toldOf(data)) || lastActionOf(data)?.status === 'failed';
}

// Ronin's words on the ones it kept apart.
export function keptSaid(data: ChangesView | undefined): string | null {
  const n = keptCount(data);
  if (!n || !data?.kept) return null;

  return `El taller hizo falta para otra corrida: ${n === 1 ? 'el cambio sin enviar quedó' : `los ${n} cambios sin enviar quedaron`} en la rama ${data.kept.branch}.`;
}

export function ChangeActions({ item, repo, can }: { item: string; repo: string; can: boolean }) {
  const shell = useShell();
  const me = useSession().me;
  const w = useWords()(repo);
  const { data } = usePrChanges(item, true);
  const act = useChangeAction(item);
  const [sending, setSending] = useState(false);
  const [composing, setComposing] = useState(false);

  const round = currentRound(data);
  const done = round.filter((c) => c.status === 'done');
  const owner = data?.owner ?? null;
  const mine = !owner || owner === me;
  const kept = data?.changes?.filter((c) => c.status === 'kept') ?? [];
  const keptMine = kept[0]?.askedBy === me;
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
      setComposing(false);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) shell.unauthorized(e.message);
      else shell.toast(`No se pudo: ${(e as Error).message}`);
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      {acting && lastAction && <ThreadMsg login={null} busy={BUSY[lastAction.action] ?? 'trabajando…'} />}
      {lastAction?.status === 'failed' && (
        <ThreadMsg login={null} at={lastAction.askedAt}>
          <p className="bad">{lastAction.error ?? 'No se pudo.'}</p>
        </ThreadMsg>
      )}
      {!round.length && told?.result && (
        <ThreadMsg login={null} at={told.askedAt}>
          <p>
            Enviados {w.change.to}: <span className="mono">{told.result.slice(0, 7)}</span>.
          </p>
        </ThreadMsg>
      )}
      {kept.length > 0 && (
        <ThreadMsg login={null}>
          <p title={data?.kept?.why ?? undefined}>{keptSaid(data)}</p>
        </ThreadMsg>
      )}
      {can && kept.length > 0 && keptMine && !acting && (
        <div className="tfoot">
          <button type="button" className="btn-s primary" disabled={off} onClick={() => void action({ action: 'bring' })}>
            Traer de vuelta
          </button>
          <MoreActions
            items={[
              ...(lastAction?.action === 'bring' && lastAction.status === 'failed'
                ? [{ id: 'redo', label: 'Pedir de nuevo', disabled: off, onPick: () => void action({ action: 'redo' }) }]
                : []),
              {
                id: 'drop',
                label: 'Descartar',
                danger: true,
                disabled: off,
                onPick: () => {
                  if (window.confirm(`¿Descartar ${kept.length === 1 ? 'el cambio apartado' : `los ${kept.length} cambios apartados`} y borrar su rama?`))
                    void action({ action: 'drop' });
                },
              },
            ]}
          />
        </div>
      )}
      {can && !mine && <p className="tnote m">Los cambios sin enviar son de {owner}: hasta que los envíe o los descarte, solo esa persona pide cambios.</p>}
      {can && owner === me && done.length > 0 && !composing && (
        <div className="tfoot">
          <button type="button" className="btn-s primary" disabled={off} onClick={() => setComposing(true)}>
            Enviar
          </button>
          <MoreActions
            items={[
              ...(lastDone?.askedBy === me ? [{ id: 'undo', label: 'Deshacer el último', disabled: off, onPick: () => void action({ action: 'undo' }) }] : []),
              {
                id: 'discard',
                label: 'Descartar',
                danger: true,
                disabled: off,
                onPick: () => {
                  if (window.confirm(`¿Descartar ${done.length === 1 ? 'el cambio' : `los ${done.length} cambios`} sin enviar?`))
                    void action({ action: 'discard' });
                },
              },
            ]}
          />
        </div>
      )}
      {composing && (
        <SendBox
          item={item}
          repo={repo}
          done={done}
          sending={sending}
          send={(how) => void action({ action: 'send', how })}
          cancel={() => setComposing(false)}
        />
      )}
    </>
  );
}
