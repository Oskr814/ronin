import { useEffect, useRef, useState } from 'react';
import { useShell } from '@apps/dashboard/src/shell/hooks.js';
import type { PrFiles } from './model.js';
import { making, useAskPresentation, usePresentation, type PresentationRow } from './presentation.js';

// Asking ronin to present the PR in Archivos (#898, part 3), and a word when
// one asked here is done. What it leaves are the findings on the code (#1149):
// the presentation itself isn't shown.
export function usePresent(key: string, data: PrFiles | undefined, failed: (e: unknown) => boolean) {
  const shell = useShell();
  const [asking, setAsking] = useState(false);
  const pq = usePresentation(key, true);
  const askPresentation = useAskPresentation(key);
  const row: PresentationRow | null = pq.data?.presentation ?? null;
  const ready = row?.status === 'ready' && row.data ? row : null;
  const stale = Boolean(row && data && row.headSha !== data.headSha);
  const ask = async (again = false) => {
    setAsking(true);
    try {
      const got = await askPresentation(again);
      if (!making(got)) setAsking(false);
    } catch (e) {
      setAsking(false);
      if (!failed(e)) shell.toast(`No se pudo pedir la presentación: ${(e as Error).message}`);
    }
  };

  // Asked here and done: said once.
  const wasMaking = useRef(making(row));
  // After every draw, on purpose: it compares with the draw before.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    const now = making(row);
    if (wasMaking.current && !now && asking) {
      setAsking(false);
      if (row?.status !== 'ready') shell.toast(`No se pudo presentar: ${row?.error ?? 'ronin no respondió'}`);
    }
    wasMaking.current = now;
  });

  return { row, ready, stale, asking, ask };
}

export type Present = ReturnType<typeof usePresent>;
