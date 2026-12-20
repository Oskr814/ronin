import { showDoc, type SnapshotItem } from '@apps/dashboard/src/shell/hooks.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import type { SpecMessage, SpecSession } from '@apps/dashboard/src/lib/spec.js';
import { fileAnchor } from '@apps/dashboard/src/pages/item/files/diff.js';
import { scrollToStay } from '@apps/dashboard/src/pages/item/files/scrollToStay.js';
import { useLiveText } from '@apps/dashboard/src/lib/spec-live.js';
import { changeChips, DESIGN_FILE, sectionAnchor } from '@apps/dashboard/src/lib/spec-draft.js';
import { MessageView, type ThreadParts } from '@ui/components/conversation/Thread.js';
import { PHRASES, Working as Doing } from '@ui/components/conversation/Working.js';
import type { Message as ChatMessage } from '@ui/components/conversation/types.js';
import { RONIN } from './model.js';
import { Questions } from './Questions.js';
import { Suggestions } from './Suggestions.js';

// A message of the spec's conversation, in the conversation's chat (#841,
// #964): ronin's as text, the team's on the right; under ronin's, what it
// changed in the spec and, on its last answer, the answers it suggests.
export function Message({ m, session, item, last }: { m: SpecMessage; session: SpecSession; item: SnapshotItem; last: boolean }) {
  // A spec asked for without saying where to start: the mark above already says who asked.
  if (m.author !== RONIN && !m.text.trim() && !m.attachments.length) return null;

  const chips = changeChips(m.changed);
  const open = last && session.status !== 'closed';
  const parts: ThreadParts = {
    when,
    // Its questions close the answer, inside it (#1219).
    text: (c) =>
      c.text || m.questions.length ? (
        <>
          {c.text && <Md text={c.text} repo={item.repo} />}
          <Questions m={m} item={item} session={session} open={open} onLater={() => toSection(item.id, 'Preguntas abiertas')} />
        </>
      ) : null,
    working: (c) => <Working m={m} session={session} item={item} since={c.at} />,
    note: (c) => NOTES[c.status] ?? null,
    below: () => (
      <>
        {chips.length > 0 && (
          <div className="changed">
            Cambió en el spec:{' '}
            {chips.map((c) =>
              // A section of the draft, in the Spec tab (#1086); the design, in Archivos.
              c.kind === 'section' ? (
                <button key={c.title} title="Verla en el borrador" onClick={() => toSection(item.id, c.title)}>
                  {c.title}
                </button>
              ) : (
                <button key="design" title="Verlo en Archivos" onClick={() => jump(item.id, `${session.specDir}/${DESIGN_FILE}`)}>
                  Diseño
                </button>
              ),
            )}
          </div>
        )}
        {open && !m.questions.length && m.suggestions.length > 0 && <Suggestions m={m} item={item} session={session} />}
      </>
    ),
  };

  return <MessageView m={chatMessage(m, session)} parts={parts} />;
}

// Where a message of the team is (#931): one written while ronin answers reaches that answer.
const NOTES: Record<string, string> = { queued: 'en cola', told: 'le llega mientras responde', taken: 'ronin lo está leyendo' };

// Between steps, it also reviews the spec.
const SPEC_PHRASES = [PHRASES[0]!, 'Revisando el spec', ...PHRASES.slice(1)];

// An answer under way: its text as it comes, what it says between steps
// too, and under it what it's doing until it ends (#931).
function Working({ m, session, item, since }: { m: SpecMessage; session: SpecSession; item: SnapshotItem; since: string }) {
  const text = useLiveText(session.id, m.n, m.text);

  return (
    <>
      {text && <Md text={text} repo={item.repo} />}
      <Doing steps={m.steps} since={since} phrases={SPEC_PHRASES} />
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
    // What it said between steps, folded with them (#1219).
    ...(m.said ? { said: m.said } : {}),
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

// To the section in the Spec tab, once it's drawn, flashing it.
function toSection(item: string, section: string): void {
  showDoc(item, 'spec');
  let tries = 0;
  const find = () => {
    const el = document.getElementById(sectionAnchor(section));
    if (!el) {
      if (tries++ < 20) window.setTimeout(find, 100);
      return;
    }

    scrollToStay(el);
    el.classList.remove('flash');
    void el.offsetWidth;
    el.classList.add('flash');
  };
  window.setTimeout(find, 0);
}

// To the file in Archivos, once the tab is drawn.
function jump(item: string, path: string): void {
  showDoc(item, 'files');
  let tries = 0;
  const find = () => {
    const card = document.getElementById(fileAnchor(path));
    if (card) scrollToStay(card);
    else if (tries++ < 20) window.setTimeout(find, 100);
  };
  window.setTimeout(find, 0);
}
