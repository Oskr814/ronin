import { useState } from 'react';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { answerCard, type CardAnswer, type ChatActionView } from '@apps/dashboard/src/lib/chat/cards.js';
import { Card } from '@ui/components/conversation/Card.js';
import { changeVars } from '@apps/dashboard/src/lib/preview-vars.js';
import { useShell } from '../hooks.js';
import { draftOf, NamedVars, type NamedValues } from '../vars/NamedVars.js';
import { itemPath } from '../state/explorations.js';

// What ronin did from the page in the chat (#1081): done at once (#1334), a
// card with what was done, whole what went out in the person's name, and how
// it ended, with Volver a intentar when it failed. Only new issues, read
// whole before they're made, and the variables of a preview (#1162) wait on
// it, for who asked for them to confirm or write them.

const ENDED = new Set(['done', 'cancelled', 'replaced', 'stale', 'failed']);

export function ActionCard({ card, item, me, repo }: { card: ChatActionView; item: string | null; me: string; repo: string }) {
  const [busy, setBusy] = useState<CardAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The variables it asks for (#1162): they go to the preview, not with the card.
  const [values, setValues] = useState<NamedValues>({});
  const asking = card.status === 'pending' && card.canConfirm ? card.fields : undefined;
  const unwritten = Boolean(asking) && !asking!.some((name) => values[name]);
  const mine = card.askedBy === me;
  const shell = useShell();

  const answer = async (what: CardAnswer) => {
    setBusy(what);
    setError(null);
    try {
      const on = card.on ?? item;
      if (asking && what === 'confirm' && on) {
        await changeVars(on, draftOf(asking, values));
        setValues({});
      }
      setError(await answerCard(item, card.id, what));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const foot = () => {
    if (card.status === 'pending' && card.canConfirm)
      return (
        <>
          <button type="button" className="btn-s primary" disabled={busy !== null || unwritten} onClick={() => void answer('confirm')}>
            {busy === 'confirm' ? `${card.button}…` : card.button}
          </button>
          {/* Two ways to go on (#1467): neither is undone, so there's nothing to cancel. */}
          <button type="button" className="btn-s" disabled={busy !== null} onClick={() => void answer(card.other ? 'other' : 'cancel')}>
            {card.other ? (busy === 'other' ? `${card.other}…` : card.other) : 'Cancelar'}
          </button>
        </>
      );
    if (card.status === 'pending') return <span className="tot">Espera que {card.askedBy} la confirme</span>;
    // An answer waiting for the changes to be sent (#1080): it goes then, with no click; who asked it can still stop it.
    if (card.status === 'held')
      return (
        <>
          <span className="tot">{card.outcome}</span>
          {mine && (
            <button type="button" className="btn-s" disabled={busy !== null} onClick={() => void answer('cancel')}>
              Cancelar
            </button>
          )}
        </>
      );

    return (
      <>
        <span className={`tot${card.status === 'failed' || card.status === 'stale' ? ' crit' : ''}`}>
          {card.outcome ?? (card.status === 'running' ? 'En curso…' : '')}
          {card.url && card.status === 'done' && (
            <>
              {' '}
              <a href={card.url} target="_blank" rel="noreferrer">
                Ver
              </a>
            </>
          )}
        </span>
        {/* What it made, to go on there (#1083); also what a card that failed made before failing (#959). */}
        {(card.status === 'done' || card.status === 'failed') &&
          card.links?.map((link) => (
            <a
              key={link.id}
              className="cv-next"
              href={itemPath(link.id)}
              onClick={(e) => {
                e.preventDefault();
                shell.openItem(link.id);
              }}
            >
              {link.label}
            </a>
          ))}
        {card.status === 'failed' && mine && (
          <button type="button" className="btn-s" disabled={busy !== null} onClick={() => void answer('retry')}>
            Volver a intentar
          </button>
        )}
      </>
    );
  };

  return (
    <Card title={card.title} className={ENDED.has(card.status) ? 'done' : undefined} data-card={card.id} data-status={card.status} actions={foot()}>
      {/* The issue it's done on, when it isn't the conversation's: delegated from the workspace's chat. */}
      {card.item && (
        <a
          className="cv-item"
          href={itemPath(card.item.id)}
          onClick={(e) => {
            e.preventDefault();
            shell.openItem(card.item!.id);
          }}
        >
          {card.item.title}
        </a>
      )}
      {card.text && (
        <div className="cv-said">
          {card.text.label && <b>{card.text.label}</b>}
          <Md text={card.text.value} repo={repo} mentions />
        </div>
      )}
      {asking ? (
        <NamedVars names={asking} values={values} onChange={setValues} disabled={busy !== null} />
      ) : (
        card.fields && <p className="mono cv-fields">{card.fields.join(', ')}</p>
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
