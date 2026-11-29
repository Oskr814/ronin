import { showDoc, type SnapshotItem } from '@apps/dashboard/src/shell/hooks.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { size, type SpecMessage, type SpecSession } from '@apps/dashboard/src/lib/spec.js';
import { fileAnchor } from '@apps/dashboard/src/pages/item/files/diff.js';
import { Avatar } from '@apps/dashboard/src/pages/item/model.js';
import { SpecWorking } from '@apps/dashboard/src/pages/item/SpecWorking.js';
import { RONIN } from './model.js';
import { Suggestions } from './Suggestions.js';

// A message of the spec's conversation: ronin's on the left, the team's on the right.
export function Message({ m, session, item, last }: { m: SpecMessage; session: SpecSession; item: SnapshotItem; last: boolean }) {
  if (m.author === RONIN && m.status === 'notice') return <div className="spec-mark note">{m.text}</div>;
  // A spec asked for without saying where to start: the mark above already says who asked.
  if (m.author !== RONIN && !m.text.trim() && !m.attachments.length) return null;
  const mine = m.author !== RONIN;
  const working = m.author === RONIN && m.status === 'working';

  return (
    <div className={`msg${mine ? ' mine' : ''}${m.status === 'failed' ? ' failed' : ''}`} data-n={m.n}>
      {mine ? <Avatar login={m.author} /> : <span className="av ronin">浪</span>}
      <div className="body">
        <div className="who">
          <b>{m.author}</b>
          <span>{when(m.createdAt)}</span>
          {mine && m.status !== 'done' && <span>· {m.status === 'queued' ? 'en cola' : 'ronin lo está leyendo'}</span>}
        </div>
        <div className="bubble">
          {working ? (
            <SpecWorking steps={m.steps} since={m.createdAt} />
          ) : m.text ? (
            <Md text={m.text} repo={item.repo} />
          ) : (
            <span className="m">{mine ? '(sin texto)' : 'La respuesta se cortó antes de terminar.'}</span>
          )}
        </div>
        {m.attachments.length > 0 && (
          <div className="att in">
            {m.attachments.map((a, i) => (
              <a key={i} className="att-f" href={`/api/spec/${encodeURIComponent(session.id)}/attachments/${m.n}/${i}`} target="_blank" rel="noopener">
                <span className="n">{a.name}</span>
                <span className="z">{size(a.size)}</span>
              </a>
            ))}
          </div>
        )}
        {m.changed.length > 0 && (
          <div className="changed">
            Cambió en el spec:{' '}
            {m.changed.map((c, i) => (
              <button key={i} title="Verlo en Archivos" onClick={() => jump(item.id, `${session.specDir}/${c.file}`)}>
                {c.section ? `${c.file} · ${c.section}` : c.file}
              </button>
            ))}
          </div>
        )}
        {last && session.status !== 'closed' && m.suggestions.length > 0 && <Suggestions m={m} item={item} session={session} />}
      </div>
    </div>
  );
}

// To the file in Archivos, once the tab is drawn.
function jump(item: string, path: string): void {
  showDoc(item, 'files');
  let tries = 0;
  const find = () => {
    const card = document.getElementById(fileAnchor(path));
    if (card) card.scrollIntoView({ block: 'start' });
    else if (tries++ < 20) window.setTimeout(find, 100);
  };
  window.setTimeout(find, 0);
}
