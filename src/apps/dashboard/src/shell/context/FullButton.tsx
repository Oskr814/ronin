import { S } from '../state/store.js';
import { toggleChatFull } from '../state/chat.js';

// The chat over the whole center, or back beside the page (#1078).
export function FullButton() {
  const full = S.chat.view === 'full';
  const label = full ? 'Volver al costado' : 'Pantalla completa';

  return (
    <button type="button" className="ctx-full" title={label} aria-label={label} onClick={toggleChatFull}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d={full ? 'M4 14h6v6M20 10h-6V4M14 10l7-7M10 14l-7 7' : 'M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7'} />
      </svg>
    </button>
  );
}
