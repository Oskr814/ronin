import { showDoc, type SnapshotItem } from '@apps/dashboard/src/shell/hooks.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import type { SpecMessage, SpecSession } from '@apps/dashboard/src/lib/spec.js';
import { fileAnchor } from '@apps/dashboard/src/pages/item/files/diff.js';
import { Avatar } from '@apps/dashboard/src/pages/item/model.js';
import { SpecWorking } from '@apps/dashboard/src/pages/item/SpecWorking.js';
import { useLiveText } from '@apps/dashboard/src/lib/spec-live.js';
import { MessageView, type ThreadParts } from '@ui/components/conversation/Thread.js';
import type { Message as ChatMessage } from '@ui/components/conversation/types.js';
import { RONIN } from './model.js';
import { Suggestions } from './Suggestions.js';

// A message of the spec's conversation, in the conversation's chat (#841):
// ronin's on the left, the team's on the right; under ronin's, what it
// changed in the spec and, on its last answer, the answers it suggests.
export function Message({ m, session, item, last }: { m: SpecMessage; session: SpecSession; item: SnapshotItem; last: boolean }) {
  // A spec asked for without saying where to start: the mark above already says who asked.
  if (m.author !== RONIN && !m.text.trim() && !m.attachments.length) return null;

  const parts: ThreadParts = {
    avatar: (c) => (c.fromAgent ? <span className="av ronin">浪</span> : <Avatar login={c.author} />),
    when,
    text: (c) => (c.text ? <Md text={c.text} repo={item.repo} /> : null),
    working: (c) => <Working m={m} session={session} item={item} since={c.at} />,
    note: (c) => NOTES[c.status] ?? null,
    below: () => (
      <>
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
      </>
    ),
  };

  return <MessageView m={chatMessage(m, session)} parts={parts} />;
}

// Where a message of the team is (#931): one written while ronin answers reaches that answer.
const NOTES: Record<string, string> = { queued: 'en cola', told: 'le llega mientras responde', taken: 'ronin lo está leyendo' };

// An answer under way: its text as it comes, what it says between steps
// too, and under it what it's doing until it ends (#931).
function Working({ m, session, item, since }: { m: SpecMessage; session: SpecSession; item: SnapshotItem; since: string }) {
  const text = useLiveText(session.id, m.n, m.text);

  return (
    <>
      {text && <Md text={text} repo={item.repo} />}
      <SpecWorking steps={m.steps} since={since} />
    </>
  );
}

// The spec's message as the chat shows any.
export function chatMessage(m: SpecMessage, session: Pick<SpecSession, 'id'>): ChatMessage {
  return {
    id: String(m.n),
    author: m.author,
    fromAgent: m.author === RONIN,
    at: m.createdAt,
    text: m.text,
    status: m.status,
    steps: m.steps,
    files: m.attachments.map((a, i) => ({
      name: a.name,
      size: a.size,
      // One still on its way (sent a moment ago) has nowhere to open yet.
      ...(m.n > 0 ? { href: `/api/spec/${encodeURIComponent(session.id)}/attachments/${m.n}/${i}` } : {}),
    })),
  };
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
