import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

// The box under a conversation with ronin (#841): it grows with what's
// written, up to its max height in the page's CSS; files are pasted,
// dropped or picked (the conversation says which and how many). The text
// is the page's, so a draft survives the box going and coming back. The
// page's CSS styles .chat-composer.

export interface ComposerProps {
  text: string;
  onText: (text: string) => void;
  onSend: () => void;
  // Ctrl+Enter in the tablero, where Enter is a new line; Enter in the portal.
  sendKey: 'enter' | 'ctrl-enter';
  placeholder: string;
  label: string;
  // While ronin answers, or while it's sending.
  disabled?: boolean;
  canSend: boolean;
  sendLabel?: ReactNode;
  // Files the person pastes, drops or picks; without it, the box takes none.
  onFiles?: (files: File[]) => void;
  accept?: string;
  attachLabel?: string;
  // The files on their way, above the line of buttons.
  files?: ReactNode;
  error?: string | null;
  // Left of the buttons: what the box says (how to send, where it goes).
  hint?: ReactNode;
  // Buttons before Enviar.
  actions?: ReactNode;
  maxLength?: number;
  id?: string;
}

export function Composer(p: ComposerProps) {
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;

    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
  }, [p.text]);
  const send = () => {
    if (!p.disabled && p.canSend) p.onSend();
  };

  return (
    <div
      className={`chat-composer${p.disabled ? ' off' : ''}${drag ? ' drag' : ''}`}
      onDragOver={(e) => {
        if (!p.onFiles) return;
        e.preventDefault();
        setDrag(true);
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        if (!p.onFiles) return;
        e.preventDefault();
        setDrag(false);
        p.onFiles([...e.dataTransfer.files]);
      }}
    >
      <textarea
        ref={box}
        {...(p.id ? { id: p.id } : {})}
        value={p.text}
        placeholder={p.placeholder}
        aria-label={p.label}
        {...(p.maxLength ? { maxLength: p.maxLength } : {})}
        onChange={(e) => p.onText(e.target.value)}
        onKeyDown={(e) => {
          const enter = e.key === 'Enter' && !e.nativeEvent.isComposing;
          if (enter && p.sendKey === 'ctrl-enter' && (e.ctrlKey || e.metaKey)) send();
          if (enter && p.sendKey === 'enter' && !e.shiftKey) {
            e.preventDefault();
            send();
          }
          if (e.key === 'Escape') e.currentTarget.blur();
        }}
        onPaste={(e) => {
          const pasted = [...e.clipboardData.files];
          if (!pasted.length || !p.onFiles) return;

          e.preventDefault();
          p.onFiles(pasted);
        }}
      />
      {p.files}
      {p.error && (
        <div className="att-bad" role="alert">
          {p.error}
        </div>
      )}
      <div className="r">
        {p.onFiles && (
          <>
            <button
              type="button"
              className="btn-s icon"
              title={p.attachLabel ?? 'Adjuntar archivos'}
              aria-label={p.attachLabel ?? 'Adjuntar archivos'}
              disabled={p.disabled}
              onClick={() => picker.current?.click()}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M21 11.5l-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l8.6-8.6a3.7 3.7 0 0 1 5.2 5.2l-8.6 8.6a1.8 1.8 0 0 1-2.6-2.6l7.9-7.9" />
              </svg>
            </button>
            <input
              ref={picker}
              type="file"
              multiple
              {...(p.accept ? { accept: p.accept } : {})}
              hidden
              onChange={(e) => {
                p.onFiles?.([...(e.target.files ?? [])]);
                e.target.value = '';
              }}
            />
          </>
        )}
        {p.hint && <span className="m">{p.hint}</span>}
        {p.actions}
        <button type="button" className="btn-s primary" disabled={p.disabled || !p.canSend} onClick={send}>
          {p.sendLabel ?? 'Enviar'}
        </button>
      </div>
    </div>
  );
}
