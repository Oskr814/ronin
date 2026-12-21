import { useState } from 'react';
import { ApiError } from '@apps/dashboard/src/api.js';
import { useSession, useShell } from '@apps/dashboard/src/shell/hooks.js';
import { canDo } from '@apps/dashboard/src/shell/state.js';
import { currentRound, useChangeAction, usePrChanges, type SendHow } from '../changes.js';
import { expectOwnHead } from '../heads.js';
import { SendBox } from './SendBox.js';

// What's done with the changes asked of ronin not sent yet, from the top bar
// while they show in Archivos (#1028): discarding them, or sending them as
// the box says. Their owner's, with permission to act on the PR.
export function UnsentActions({ item, repo }: { item: string; repo: string }) {
  const shell = useShell();
  const me = useSession().me;
  const { data } = usePrChanges(item, true);
  const act = useChangeAction(item);
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const done = currentRound(data).filter((c) => c.status === 'done');
  // What's going on, said as the thread says it: «Enviando…», «Descartando…».
  const going = (data?.actions ?? []).find((a) => a.status === 'pending' || a.status === 'running');
  // The last send or discard that failed: nothing changed, and the bar says why.
  const last = data?.actions?.[0];
  const failed = last?.status === 'failed' && (last.action === 'send' || last.action === 'discard') ? last : null;
  if (!done.length || data?.owner !== me || !canDo(repo, 'acciones')) return null;

  const run = async (action: { action: 'discard' } | { action: 'send'; how: SendHow }) => {
    setSending(true);
    try {
      await act(action);
      if (action.action === 'send') expectOwnHead(item);
      setOpen(false);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) shell.unauthorized(e.message);
      else shell.toast(`No se pudo: ${(e as Error).message}`);
    } finally {
      setSending(false);
    }
  };

  return (
    <span className="cmt-acts">
      {going ? (
        <span className="busy" role="status">
          <span className="dot live" aria-hidden="true" />
          {going.action === 'send' ? 'Enviando…' : going.action === 'discard' ? 'Descartando…' : 'Trabajando…'}
        </span>
      ) : (
        <>
          {failed && (
            <span className="bad" title={failed.error ?? undefined}>
              {failed.error ?? `No se pudo ${failed.action === 'send' ? 'enviar' : 'descartar'}.`}
            </span>
          )}
          <button
            type="button"
            className="btn-s"
            disabled={sending}
            onClick={() => {
              if (window.confirm(`¿Descartar ${done.length === 1 ? 'el cambio' : `los ${done.length} cambios`} sin enviar?`)) void run({ action: 'discard' });
            }}
          >
            Descartar
          </button>
          <button type="button" className="btn-s primary" disabled={sending} aria-expanded={open} onClick={() => setOpen(!open)}>
            Enviar…
          </button>
        </>
      )}
      {open && (
        <div className="cmt-send">
          <SendBox item={item} repo={repo} done={done} sending={sending} send={(how) => void run({ action: 'send', how })} cancel={() => setOpen(false)} />
        </div>
      )}
    </span>
  );
}
