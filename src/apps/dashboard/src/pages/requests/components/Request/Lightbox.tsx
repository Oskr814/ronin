import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { imagePath } from '@apps/dashboard/src/pages/requests/model.js';

// One of the request's images, big, until Escape or Cerrar.
export function Lightbox({ n, file, close }: { n: number; file: string; close: () => void }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  });
  return createPortal(
    <div id="lightbox" className="lightbox">
      <div className="lt">
        <b>P-{n}</b>
        <span className="m">{file}</span>
        <button id="lb-x" onClick={close}>
          Cerrar ✕
        </button>
      </div>
      <div className="lb">
        <figure>
          <div>
            <img src={imagePath(n, file)} alt="" />
          </div>
        </figure>
      </div>
    </div>,
    document.body,
  );
}
