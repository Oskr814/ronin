import { useState } from 'react';
import { useSession } from '@apps/dashboard/src/shell/hooks.js';
import { evidenceSrc } from '@apps/dashboard/src/lib/md.js';
import type { FindingImage } from '@apps/dashboard/src/pages/item/findingCards.js';

export function Thumb({ img, k, pressed, pick }: { img: FindingImage; k: number; pressed: boolean; pick: () => void }) {
  const session = useSession();
  const local = evidenceSrc(session.repos, img.url);
  const [failed, setFailed] = useState(false);
  return (
    <button className="thumb" aria-pressed={pressed} title={img.nota ?? `Antes ${k + 1}`} onClick={pick}>
      {local && !failed ? <img src={local} alt="" onError={() => setFailed(true)} /> : k + 1}
    </button>
  );
}
