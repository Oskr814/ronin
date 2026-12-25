import { useEffect, type RefObject } from 'react';
import { openSettings, S } from '../state.js';
import { dayOf, daysAgo, useVersion } from './query.js';

// The notice of a new version (#1357), out of its badge. It's over with
// either button, Escape or a click anywhere else, while it's in sight: not
// with the sidebar folded, nor on a phone with the page over it.
export function VersionPopover({ box, onSeen }: { box: RefObject<HTMLElement | null>; onSeen(): void }) {
  const { data, pending, next, many } = useVersion();

  useEffect(() => {
    const hidden = () => (window.matchMedia('(max-width: 760px)').matches ? S.m !== 'list' : S.rail);
    const outside = (e: MouseEvent) => {
      if (!hidden() && !box.current?.querySelector('.up-pop')?.contains(e.target as Node)) onSeen();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !hidden()) onSeen();
    };
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', escape);

    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [box, onSeen]);

  if (!next) return null;

  return (
    <div className={many ? 'up-pop many' : 'up-pop'} role="status">
      <b>{many ? `${pending.length} actualizaciones pendientes` : 'Actualización disponible'}</b>
      <p>
        {many
          ? `Esta instalación sigue en ${data!.installed}, de ${daysAgo(dayOf(data!.installed!))}. Se ponen al día todas juntas.`
          : `La versión ${next} ya se puede instalar.`}
      </p>
      <div className="up-acts">
        <button
          className="btn-s primary"
          onClick={() => {
            onSeen();
            openSettings('instalacion');
          }}
        >
          Ver qué cambia
        </button>
        <button className="btn-s" onClick={onSeen}>
          Ahora no
        </button>
      </div>
    </div>
  );
}
