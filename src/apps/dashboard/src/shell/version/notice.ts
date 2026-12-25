import { useEffect, useState } from 'react';
import { S } from '../state.js';
import { useVersion, versionSeen } from './query.js';

// When the notice of a new version comes out (#1357): once per person and
// version, from its badge and once this one has come in. Opening the menu or
// being in Instalación, which already say it, counts as told.

const AFTER_BADGE_MS = 1_000;

export function useVersionNotice(menuOpen: boolean) {
  const { data, pending, next, many } = useVersion();
  const [out, setOut] = useState(false);
  const fresh = Boolean(next && data?.seen !== next);
  const told = menuOpen || (S.page === 'ajustes' && S.aj.sec === 'instalacion');

  useEffect(() => {
    if (!fresh || !next) return setOut(false);
    if (told) return versionSeen(next);

    const timer = setTimeout(() => setOut(true), AFTER_BADGE_MS);

    return () => clearTimeout(timer);
  }, [fresh, told, next]);

  return {
    fresh,
    out: out && fresh && !told,
    seen: () => next && versionSeen(next),
    text: !next ? null : many ? `${pending.length} actualizaciones pendientes` : 'Actualización disponible',
  };
}
