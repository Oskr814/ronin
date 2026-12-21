import { useEffect, useRef, useState } from 'react';
import { ago } from '@ui/time.js';
import type { SpecVersion } from '@apps/dashboard/src/lib/spec.js';

// Above Archivos of a spec in ronin (#1141), as the commit menu of a pull
// request (#946): the spec as it is now, or what one of its versions
// changed, each answer of ronin's that changed it. With one chosen, the
// one before and after, and back to now (✕ or Esc).

const files = (n: number) => `${n} ${n === 1 ? 'archivo' : 'archivos'}`;

export const versionLabel = (versions: SpecVersion[], sha: string | null) => {
  const at = versions.findIndex((v) => v.sha === sha);

  return at < 0 ? 'Versión actual' : `Cambio ${versions.length - at} de ${versions.length}`;
};

export function SpecVersionPicker({
  versions,
  chosen,
  now,
  choose,
}: {
  versions: SpecVersion[];
  chosen: string | null;
  now: number;
  choose: (sha: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;

    const away = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;

      e.stopPropagation();
      setOpen(false);
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc, true);

    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc, true);
    };
  }, [open]);

  // Esc: back to now, unless something open takes it first.
  useEffect(() => {
    if (!chosen) return;

    const key = (e: KeyboardEvent) => {
      const at = e.target instanceof Element ? e.target : null;
      if (e.key !== 'Escape' || e.defaultPrevented || at?.closest('input, textarea, select, [role="menu"]')) return;

      choose(null);
    };
    document.addEventListener('keydown', key);

    return () => document.removeEventListener('keydown', key);
  }, [chosen, choose]);

  if (!versions.length) return null;

  const pick = (sha: string | null) => {
    choose(sha);
    setOpen(false);
    const diffs = document.getElementById('fdiffs');
    if (diffs) diffs.scrollTop = 0;
  };
  const at = versions.findIndex((v) => v.sha === chosen);
  // The list is the newest first: the one before is older, further on.
  const older = at >= 0 ? versions[at + 1] : undefined;
  const newer = at > 0 ? versions[at - 1] : undefined;

  return (
    <div className="cmt-nav">
      <span className="cmt-pick" ref={box}>
        <button type="button" className="btn-s" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
          {versionLabel(versions, chosen)} ▾
        </button>
        {open && (
          <div className="menu" role="menu" aria-label="Qué versión">
            <button type="button" role="menuitemradio" aria-checked={at < 0} onClick={() => pick(null)}>
              <b>Versión actual</b>
              <span className="k">{now}</span>
              <small>Los archivos como están ahora</small>
            </button>
            <h4>Cambios del spec, el más nuevo primero</h4>
            {versions.map((v) => (
              <button key={v.sha} type="button" role="menuitemradio" aria-checked={v.sha === chosen} onClick={() => pick(v.sha)}>
                <b>{v.subject}</b>
                <span className="k">{v.sha.slice(0, 7)}</span>
                <small>{[v.author, ago(v.at), files(v.files)].join(' · ')}</small>
              </button>
            ))}
          </div>
        )}
      </span>
      {at >= 0 && (
        <>
          <button type="button" className="btn-s ico" title="Anterior" aria-label="Anterior" disabled={!older} onClick={() => older && pick(older.sha)}>
            ←
          </button>
          <button type="button" className="btn-s ico" title="Siguiente" aria-label="Siguiente" disabled={!newer} onClick={() => newer && pick(newer.sha)}>
            →
          </button>
          <span className="subj" title={versions[at]!.subject}>
            {versions[at]!.subject}
          </span>
          <button type="button" className="btn-s ico" title="Ver la versión actual (Esc)" aria-label="Ver la versión actual" onClick={() => pick(null)}>
            ✕
          </button>
        </>
      )}
    </div>
  );
}
