import { useEffect } from 'react';
import { createPortal } from 'react-dom';

// A screenshot, big, until Escape or Cerrar.
export function Zoom({ src, close }: { src: string; close: () => void }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    addEventListener('keydown', onKey);

    return () => removeEventListener('keydown', onKey);
  });

  return createPortal(
    <div className="lightbox" role="dialog" aria-modal="true" aria-label="Captura">
      <div className="lt">
        <button type="button" onClick={close}>
          Cerrar
        </button>
      </div>
      <div className="lb">
        <figure>
          <div>
            <img src={src} alt="" />
          </div>
        </figure>
      </div>
    </div>,
    document.body,
  );
}
