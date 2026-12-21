import { useState } from 'react';
import { Composer } from '@ui/components/conversation/Composer.js';
import { Unsent } from '@ui/components/conversation/Unsent.js';
import type { Pick } from '../frame.js';
import { post, Refused, sendMessage, type LiveChatView, type Mode } from './api.js';
import { PickButton, Picked } from './Panel.js';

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
        <Unsent
          count={live.unsent.count}
          see={
            // Archivos, in the dashboard, on the unsent ones.
            live.dashboard && (
              <a href={`${live.dashboard}?tab=files&commit=unsent`} target="_blank" rel="noopener">
                Ver ↗
              </a>
            )
          }
        >
          <button type="button" className="btn-s" disabled={sending || working} onClick={() => void act(() => post('changes/discard'))}>
            Descartar
          </button>
          <button type="button" className="btn-s primary" disabled={sending || working} onClick={() => void act(() => post('changes/send'))}>
            Enviar
          </button>
        </Unsent>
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
        files={picked && <Picked pick={picked} onUnpick={onUnpick} />}
        pills={
          live.edits && (
            <select className="cv-pill" aria-label="Modo" value={chosen} onChange={(e) => setChosen(e.target.value as Mode)}>
              <option value="change">Cambiar</option>
              <option value="ask">Preguntar</option>
            </select>
          )
        }
        actions={<PickButton picking={picking} onPick={onPick} />}
      />
    </div>
  );
}
