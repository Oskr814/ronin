import { useEffect, useRef, useState } from 'react';
import { useShell } from '../hooks.js';
import { openSettings, S } from '../state.js';
import { useVersion, type Update } from './query.js';
import { DOING, percentOf } from './steps.js';

// An update going (#1357), in the status bar of every page but Instalación,
// which shows its steps. Whoever saw it go is told when it ends.

const SAID_MS = 5_000;

export function useUpdateFoot(): Update | null {
  const shell = useShell();
  const { update } = useVersion();
  const [said, setSaid] = useState(false);
  const was = useRef(update?.state);
  const there = S.page === 'ajustes' && S.aj.sec === 'instalacion';
  const state = update?.state;

  useEffect(() => {
    const ended = was.current === 'going' && state === 'done';
    was.current = state;
    if (!ended) return;
    if (there) return shell.toast(`La instalación quedó en ${update!.version}.`);

    setSaid(true);
    const timer = setTimeout(() => setSaid(false), SAID_MS);

    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only as it ends
  }, [state]);

  return !there && (state === 'going' || (said && state === 'done')) ? update! : null;
}

export function UpdateFoot({ update }: { update: Update }) {
  const { data } = useVersion();
  const done = update.state === 'done';
  const percent = percentOf(update, data!.server);

  return (
    <button className={done ? 'up-foot done' : 'up-foot'} title="Ver la actualización" onClick={() => openSettings('instalacion')}>
      {done ? null : <span className="up-spin" aria-hidden="true" />}
      <b>{done ? 'Actualizado' : DOING[update.step]()}</b>
      <span className="up-what">{update.version}</span>
      {done ? null : (
        <>
          <span className="up-fill" aria-hidden="true">
            <i style={{ transform: `scaleX(${percent / 100})` }} />
          </span>
          <em>{percent}%</em>
        </>
      )}
    </button>
  );
}
