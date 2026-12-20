import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

// The box under a conversation with ronin (#841), fixed at its foot (#964):
// rounded, it grows with what's written up to about ten lines and only then
// scrolls; inside it, as pills, what the conversation needs chosen (agent,
// model, repository), and a round button that sends or, while ronin
// answers and nothing is written, stops it. Files are pasted, dropped or
// picked (the conversation says which and how many). The text is the
// page's, so a draft survives the box going and coming back. The page's
// CSS styles .chat-composer.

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
  // What the round button says to who can't see it: «Enviar», «Enviar a Ana».
  sendLabel?: string;
  // ronin answering: with nothing written, the round button stops it.
  onStop?: () => void;
  stopTitle?: string;
  // Files the person pastes, drops or picks; without it, the box takes none.
  onFiles?: (files: File[]) => void;
  accept?: string;
  attachLabel?: string;
  // The files on their way, above the line of buttons.
  files?: ReactNode;
  error?: string | null;
  // Inside the box, at its foot: what the conversation needs chosen, as pills.
  pills?: ReactNode;
  // Left of the buttons: what the box says (where it goes).
  hint?: ReactNode;
  // Buttons before the round one.
  actions?: ReactNode;
  // Floating over the box, taking no room: what the conversation waits for (#1219).
  above?: ReactNode;
  maxLength?: number;
  id?: string;
  // Before the box's own keys: a key it handles (preventDefault) goes no further.
  onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
}

export function Composer(p: ComposerProps) {
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  useLayoutEffect(() => {
    if (box.current) fit(box.current);
  }, [p.text]);
  // Measured narrow (a panel that opens), the placeholder took many lines: with its width, it's measured again (#1174).
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;

    let width = el.clientWidth;
    const watch = new ResizeObserver(() => {
      if (el.clientWidth === width) return;

      width = el.clientWidth;
      fit(el);
    });
    watch.observe(el);

    return () => watch.disconnect();
  }, []);
  const send = () => {
    if (!p.disabled && p.canSend) p.onSend();
  };
  const stops = p.onStop && !p.canSend;
  const sendLabel = p.sendLabel ?? 'Enviar';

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
      {p.above}
      <textarea
        ref={box}
        rows={1}
        {...(p.id ? { id: p.id } : {})}
        value={p.text}
        placeholder={p.placeholder}
        aria-label={p.label}
        {...(p.maxLength ? { maxLength: p.maxLength } : {})}
        onChange={(e) => p.onText(e.target.value)}
        onKeyDown={(e) => {
          p.onKeyDown?.(e);
          if (e.defaultPrevented) return;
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
              className="cv-icon"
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
        {p.pills}
        {p.hint && <span className="m">{p.hint}</span>}
        <span className="sp" />
        {p.actions}
        {stops ? (
          <button type="button" className="cv-send stop" aria-label="Detener" title={p.stopTitle ?? 'Detener'} onClick={p.onStop}>
            <svg viewBox="0 0 12 12" aria-hidden="true">
              <rect width="12" height="12" rx="2" />
            </svg>
          </button>
        ) : (
          <button
            type="button"
            className="cv-send"
            aria-label={sendLabel}
            title={`${sendLabel} (${p.sendKey === 'ctrl-enter' ? 'Ctrl Enter' : 'Enter'})`}
            disabled={p.disabled || !p.canSend}
            onClick={send}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 19V5M5 12l7-7 7 7" />
            </svg>
          </button>
        )}
      </div>
    </div>
  );
}

// The box's height, that of what's written (or its placeholder) at its width.
function fit(el: HTMLTextAreaElement) {
  el.style.height = 'auto';
  // The box is content-box: its height leaves out the padding, and scrollHeight includes it.
  const { paddingTop, paddingBottom } = getComputedStyle(el);
  el.style.height = `${el.scrollHeight - parseFloat(paddingTop) - parseFloat(paddingBottom)}px`;
}
