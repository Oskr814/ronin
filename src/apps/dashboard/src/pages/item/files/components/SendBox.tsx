import { useState } from 'react';
import { useSession, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { proposedMessage, type PrChange, type SendHow } from '../changes.js';
import { useCommits } from '../commits.js';
import { Busy } from './Busy.js';

// How the changes asked of ronin go to the PR (#1028): into one of its
// commits (an amend or a rebase, pushed with a lease), as one new commit,
// or one per change. The same box as a comment's: its text, and its buttons
// below.
export function SendBox({
  item,
  repo,
  done,
  sending,
  send,
  cancel,
}: {
  item: string;
  repo: string;
  done: PrChange[];
  sending: boolean;
  send(how: SendHow): void;
  cancel(): void;
}) {
  const w = useWords()(repo);
  const me = useSession().me;
  const commits = useCommits(item, true).data?.commits ?? [];
  const [kind, setKind] = useState<'into' | 'squash' | 'each'>('into');
  const [target, setTarget] = useState<string | null>(null);
  const [message, setMessage] = useState(() => proposedMessage(done));
  // Newest first; the last one by default, an amend.
  const newest = [...commits].reverse();
  const into = target ?? newest[0]?.sha ?? null;
  const at = commits.findIndex((c) => c.sha === into);
  const rewritten = at >= 0 ? commits.slice(at) : [];
  // Logins in any case: GitHub's say Ana-Dev, the session ana-dev.
  const others = [...new Set(rewritten.map((c) => c.author).filter((a) => a && a.toLowerCase() !== me?.toLowerCase()))];
  const how: SendHow | null = kind === 'into' ? (into ? { into } : null) : kind === 'squash' ? (message.trim() ? { squash: message } : null) : { each: true };

  return (
    <div className="dcomp chg-send" role="group" aria-label={`Enviar ${w.change.to}`}>
      <div className="chg-how">
        <label className={kind === 'into' ? 'on' : ''}>
          <input type="radio" name="chg-how" checked={kind === 'into'} disabled={!newest.length} onChange={() => setKind('into')} />
          <span>Dentro de un commit {w.change.of}</span>
        </label>
        {kind === 'into' && (
          <div className="sub">
            <select value={into ?? ''} aria-label="Commit" onChange={(e) => setTarget(e.target.value)}>
              {newest.map((c) => (
                <option key={c.sha} value={c.sha}>
                  {c.sha.slice(0, 7)} · {c.subject}
                </option>
              ))}
            </select>
            <p className="m">
              {rewritten.length <= 1 ? 'Es el último: se reescribe ese commit.' : `Se reescriben ese commit y los ${rewritten.length - 1} que vienen después.`}{' '}
              Se sube con push forzado; si alguien subió algo mientras tanto, no se sube nada.
            </p>
            {others.length > 0 && <p className="m warn">También cambia el sha de commits de {others.join(', ')}.</p>}
          </div>
        )}
        <label className={kind === 'squash' ? 'on' : ''}>
          <input type="radio" name="chg-how" checked={kind === 'squash'} onChange={() => setKind('squash')} />
          <span>Un commit nuevo</span>
        </label>
        {kind === 'squash' && (
          <div className="sub">
            <textarea value={message} rows={3} aria-label="Mensaje del commit" placeholder="Mensaje del commit" onChange={(e) => setMessage(e.target.value)} />
          </div>
        )}
        {done.length > 1 && (
          <label className={kind === 'each' ? 'on' : ''}>
            <input type="radio" name="chg-how" checked={kind === 'each'} onChange={() => setKind('each')} />
            <span>Uno por pedido, los {done.length} como están</span>
          </label>
        )}
      </div>
      <div className="dfoot">
        {sending ? (
          <Busy>Enviando…</Busy>
        ) : (
          <>
            <button type="button" className="btn-s primary" disabled={!how} onClick={() => how && send(how)}>
              Enviar {w.change.to}
            </button>
            <button type="button" className="btn-s" onClick={cancel}>
              Cancelar
            </button>
          </>
        )}
      </div>
    </div>
  );
}
