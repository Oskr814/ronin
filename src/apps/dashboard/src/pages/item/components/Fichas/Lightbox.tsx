import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { Exploration } from '@apps/dashboard/src/api.js';
import { useSession } from '@apps/dashboard/src/shell/hooks.js';
import { evidenceSrc } from '@apps/dashboard/src/lib/md.js';
import { fichaKey, type FindingImage } from '@apps/dashboard/src/pages/item/findingCards.js';

// The finding's screenshots in large: the before shown next to the after;
// ←/→ go through the befores. It has the keys while it's open.
export function Lightbox({
  data,
  lb,
  set,
  old,
}: {
  data: Exploration;
  lb: { ficha: string; antes: number; only: 'despues' | null };
  set: (lb: { ficha: string; antes: number; only: 'despues' | null } | null) => void;
  old: boolean;
}) {
  const session = useSession();
  const f = data.fichas.find((x) => fichaKey(x) === lb.ficha);
  const live = useRef({ lb, f });
  live.current = { lb, f };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const { lb, f } = live.current;
      event.stopPropagation();
      if (event.key === 'Escape') set(null);
      else if (event.key === 'ArrowRight' && f && lb.antes < f.antes.length - 1) set({ ...lb, antes: lb.antes + 1 });
      else if (event.key === 'ArrowLeft' && lb.antes > 0) set({ ...lb, antes: lb.antes - 1 });
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [set]);
  if (!f) return null;
  const after = f.despues && (old && f.previousAfterImage ? f.previousAfterImage : f.despues);
  const before = f.antes[lb.antes];
  const shown: Array<[string, FindingImage | undefined]> =
    lb.only === 'despues' || !before
      ? [['Después', after]]
      : [
          [`Antes${f.antes.length > 1 ? ` ${lb.antes + 1} de ${f.antes.length}` : ''}`, before],
          ...(after ? [['Después', after] as [string, FindingImage]] : []),
        ];
  return createPortal(
    <div id="lightbox" className="lightbox">
      <div className="lt">
        <b>{f.id}</b>
        <span className="m">{f.titulo}</span>
        {f.antes.length > 1 && (
          <span className="m keys kbd-hint">
            <kbd>←</kbd> <kbd>→</kbd> otra captura del antes
          </span>
        )}
        <button id="lb-x" onClick={() => set(null)}>
          Cerrar ✕
        </button>
      </div>
      <div className="lb">
        {shown
          .filter(([, img]) => img && evidenceSrc(session.repos, img.url))
          .map(([label, img]) => (
            <figure key={label}>
              <div>
                <img src={evidenceSrc(session.repos, img!.url)!} alt={img!.nota ?? label} />
              </div>
              <figcaption>
                <b>{label}</b>
                {img!.nota ? ` · ${img!.nota}` : ''}
              </figcaption>
            </figure>
          ))}
      </div>
    </div>,
    document.body,
  );
}
