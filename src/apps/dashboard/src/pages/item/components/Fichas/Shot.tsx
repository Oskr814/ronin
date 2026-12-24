import { useState } from 'react';
import { useSession } from '@apps/dashboard/src/shell/hooks.js';
import { evidenceSrc } from '@apps/dashboard/src/lib/md.js';
import type { FindingImage } from '@apps/dashboard/src/pages/item/findingCards.js';

// A screenshot ronin published, served from its clone; one that doesn't
// load leaves its label.
export function Shot({
  img,
  label,
  which,
  extra,
  zoom,
}: {
  img: FindingImage;
  label: string;
  which: 'antes' | 'despues';
  extra?: React.ReactNode;
  zoom: () => void;
}) {
  const session = useSession();
  const local = evidenceSrc(session.repos, img.url);
  const text = `[imagen${img.nota ? `: ${img.nota}` : ''}]`;
  const [failed, setFailed] = useState(false);
  return (
    <figure className={`shot ${which === 'despues' ? 'after' : ''}`}>
      <div className="lab">
        <b>{label}</b>
        {extra}
      </div>
      {local ? (
        <button className="img" onClick={zoom}>
          {failed ? text : <img src={local} alt={img.nota ?? label} onError={() => setFailed(true)} />}
        </button>
      ) : (
        <a className="img" href={img.url} target="_blank" rel="noopener noreferrer">
          {text}
        </a>
      )}
      {img.nota && <figcaption>{img.nota}</figcaption>}
    </figure>
  );
}
