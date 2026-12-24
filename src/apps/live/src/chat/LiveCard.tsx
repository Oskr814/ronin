import { useState } from 'react';
import { Card } from '@ui/components/conversation/Card.js';
import { post, Refused, type ChatActionView } from './api.js';
import { Text } from './Text.js';

// ronin's card in the preview's chat (#1081, #1084), as the dashboard draws
// it (shell/context/ActionCard.tsx). From the preview only who asked for it
// confirms the preview's own cards (levantar, bajar): the app's page runs
// the PR's code, on the chat's origin. The rest are confirmed in the
// dashboard, and say so.

const ENDED = new Set(['done', 'cancelled', 'replaced', 'stale', 'failed']);

export function LiveCard({ card, here, dashboard, onAnswered }: { card: ChatActionView; here: boolean; dashboard: string | null; onAnswered: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const answer = async (what: 'confirm' | 'cancel') => {
    setBusy(true);
    setError(null);
    try {
      await post(`chat/actions/${encodeURIComponent(card.id)}/${what}`);
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      setError(e.message);
    } finally {
      setBusy(false);
      onAnswered();
    }
  };

  const foot = () => {
    if (card.status === 'pending' && card.canConfirm && here)
      return (
        <>
          <button type="button" className="btn-s" disabled={busy} onClick={() => void answer('cancel')}>
            Cancelar
          </button>
          <button type="button" className="btn-s primary" disabled={busy} onClick={() => void answer('confirm')}>
            {busy ? `${card.button}…` : card.button}
          </button>
        </>
      );
    if (card.status === 'pending' && card.canConfirm)
      return dashboard ? (
        <a className="tot" href={dashboard} target="_blank" rel="noopener">
          Se confirma en el tablero ↗
        </a>
      ) : (
        <span className="tot">Se confirma en el tablero</span>
      );
    if (card.status === 'pending') return <span className="tot">Espera que {card.askedBy} la confirme</span>;

    return (
      <span className={`tot${card.status === 'failed' || card.status === 'stale' ? ' crit' : ''}`}>
        {card.outcome ?? (card.status === 'running' ? 'En curso…' : '')}
      </span>
    );
  };

  return (
    <Card title={card.title} className={ENDED.has(card.status) ? 'done' : undefined} data-card={card.id} data-status={card.status} actions={foot()}>
      {card.text && (
        <div className="cv-said">
          <b>{card.text.label}</b>
          <Text text={card.text.value} mentions />
        </div>
      )}
      {card.status === 'pending' && card.notes.length > 0 && (
        <ul className="cv-notes">
          {card.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      {card.warnings?.map((warning) => (
        <p key={warning} className="cv-warn">
          {warning}
        </p>
      ))}
      {error && (
        <p className="tot crit" role="alert">
          {error}
        </p>
      )}
    </Card>
  );
}
