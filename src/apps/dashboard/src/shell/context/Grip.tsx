import { useState, type MouseEvent as PointerDown } from 'react';
import { S } from '../state.js';
import { CHAT_MAX_W, CHAT_MIN_W, chatWidth, setChatWidth } from '../state/chat.js';

const STEP = 16;

// The chat's left edge: dragged, it makes the column wider or narrower,
// between 300 and 640 px; with the arrows too, for who uses the keyboard.
export function Grip() {
  const [on, setOn] = useState(false);
  const drag = (event: PointerDown) => {
    event.preventDefault();
    const shell = document.getElementById('shell');
    let width = S.chat.width;
    setOn(true);
    document.body.classList.add('resizing');
    const move = (e: MouseEvent) => {
      width = chatWidth(window.innerWidth - e.clientX);
      shell?.style.setProperty('--chat-w', `${width}px`);
    };
    const up = () => {
      setOn(false);
      document.body.classList.remove('resizing');
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      setChatWidth(width);
    };
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  };

  return (
    <div
      className={`chat-grip${on ? ' on' : ''}`}
      role="separator"
      aria-orientation="vertical"
      aria-label="Ancho del chat"
      aria-valuemin={CHAT_MIN_W}
      aria-valuemax={CHAT_MAX_W}
      aria-valuenow={S.chat.width}
      tabIndex={0}
      title="Arrastra para cambiar el ancho"
      onMouseDown={drag}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;

        e.preventDefault();
        setChatWidth(S.chat.width + (e.key === 'ArrowLeft' ? STEP : -STEP));
      }}
    />
  );
}
