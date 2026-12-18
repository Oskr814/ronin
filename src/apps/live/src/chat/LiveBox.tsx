import { useState } from 'react';
import { Composer } from '@ui/components/conversation/Composer.js';
import type { Pick } from '../frame.js';
import { post, Refused, sendMessage, type LiveChatView, type Mode } from './api.js';

// The box under the preview's chat (#1084), the conversation's own
// (ui/components/conversation/Composer.tsx): what's written goes with the
// page open and the element pointed at. Who brought the preview up asks in
// Cambiar, and the app reloads with what ronin changes; anyone else who can
// write asks in Preguntar, and the rest only read.

export interface BoxProps {
  view: LiveChatView;
  page: string;
  picked: Pick | null;
  picking: boolean;
  onPick: () => void;
  onUnpick: () => void;
  // Taken back when it couldn't go.
  onRepick: (pick: Pick | null) => void;
  onChanged: () => void;
}

export function LiveBox({ view, page, picked, picking, onPick, onUnpick, onRepick, onChanged }: BoxProps) {
  const [draft, setDraft] = useState('');
  const [chosen, setChosen] = useState<Mode>('change');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = view.live;
  const mode: Mode = live.edits ? chosen : 'ask';

  if (!view.canWrite) return <div className="lc-ro">Escribir aquí es de quien puede escribir en el repositorio. La conversación se lee entera.</div>;

  const act = async (run: () => Promise<unknown>, keep?: () => void) => {
    setSending(true);
    setError(null);
    try {
      await run();
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      setError(e.message);
      keep?.();
    } finally {
      setSending(false);
      onChanged();
    }
  };

  const send = () => {
    const text = draft.trim();
    const pick = picked;
    setDraft('');
    onUnpick();
    void act(
      () => sendMessage(text, mode, page, pick),
      () => {
        setDraft(text);
        onRepick(pick);
      },
    );
  };
  const working = view.session.working !== null;
  const conversation = view.id;
  // The changes not sent are theirs when nobody else holds the PR.
  const theirs = live.unsent.count > 0 && live.held === null;
  // Only who brought the preview up changes it from here (#1084).
  const others = live.owner !== null && live.owner.toLowerCase() !== live.me.toLowerCase();

  return (
    <div className="lc-ft">
      {others ? (
        <div className="lc-note">La preview es de {live.owner}: aquí ronin responde preguntas.</div>
      ) : (
        live.held && <div className="lc-note">{live.held}. Mientras tanto, ronin responde preguntas.</div>
      )}
      {theirs && (
        <div className="lc-unsent">
          <b>{live.unsent.count === 1 ? '1 cambio sin enviar' : `${live.unsent.count} cambios sin enviar`}</b>
          {live.dashboard && (
            <a href={`${live.dashboard}?tab=files`} target="_blank" rel="noopener">
              Ver ↗
            </a>
          )}
          <span className="sp" />
          <button type="button" className="btn-s" disabled={sending || working} onClick={() => void act(() => post('changes/discard'))}>
            Descartar
          </button>
          <button type="button" className="btn-s primary" disabled={sending || working} onClick={() => void act(() => post('changes/send'))}>
            Enviar
          </button>
        </div>
      )}
      <Composer
        text={draft}
        onText={setDraft}
        onSend={send}
        sendKey="enter"
        placeholder={mode === 'change' ? 'Pide un cambio…' : 'Pregunta sobre este cambio…'}
        label="Mensaje para ronin"
        disabled={sending}
        canSend={draft.trim().length > 0}
        {...(working && conversation ? { onStop: () => void act(() => post(`chat/${encodeURIComponent(conversation)}/stop`)) } : {})}
        error={error}
        files={
          picked && (
            <div className="refs crefs">
              <span className="ref preview" title={[picked.component, picked.file].filter(Boolean).join(' · ')}>
                <span>{picked.label}</span>
                <button type="button" aria-label={`Quitar ${picked.label}`} onClick={onUnpick}>
                  ×
                </button>
              </span>
            </div>
          )
        }
        pills={
          live.edits && (
            <select className="cv-pill" aria-label="Modo" value={chosen} onChange={(e) => setChosen(e.target.value as Mode)}>
              <option value="change">Cambiar</option>
              <option value="ask">Preguntar</option>
            </select>
          )
        }
        actions={
          <button
            type="button"
            className="cv-icon"
            aria-pressed={picking}
            title="Elegir un elemento de la página (E)"
            aria-label="Elegir un elemento de la página"
            onClick={onPick}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 4l7 17 2.5-7.5L21 11z" />
            </svg>
          </button>
        }
      />
    </div>
  );
}
