import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { type SnapshotItem, useSession, useWords } from '@apps/dashboard/src/shell/hooks.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { answering, showEarlier, useSpec, type SpecPrototype, type SpecSession } from '@apps/dashboard/src/lib/spec.js';
import { evidenceSrc } from '@apps/dashboard/src/lib/md.js';
import { ago, useNow } from '@ui/time.js';
import type { Pair } from '@ui/components/Compare.js';
import { Pairs } from '@apps/dashboard/src/pages/requests/components/Pairs.js';
import { Card } from '@ui/components/conversation/Card.js';
import { Conversation } from '@ui/components/conversation/Conversation.js';
import { Composer } from './components/SpecThread/Composer.js';
import { Message } from './components/SpecThread/Message.js';
import { lastAnswer, status } from './components/SpecThread/model.js';
import { PrototypePage } from './components/SpecThread/PrototypePage.js';

// A spec's conversation in the issue's tab (#772), in the conversation
// every talk with ronin shares (#964): ronin's answers as text, the team's
// messages in bubbles on the right; the answers ronin suggests as buttons and
// the sections of the spec it changed under each answer; one indicator
// while it reads or answers, and its text as it comes. The box below writes
// to it, with attachments, also while ronin answers (#931).
// It goes on until the spec's pull request is merged, or someone stops it.

export function SpecThread({ item }: { item: SnapshotItem }) {
  const { data } = useSpec(item.id);
  const w = useWords()(item.repo);
  const session = data?.session;
  const thread = useRef<HTMLDivElement>(null);
  // Opening the tab while the spec goes on: at its last message, where the conversation is.
  const jumped = useRef(false);
  useEffect(() => {
    if (jumped.current || !session) return;
    jumped.current = true;
    if (session.status === 'closed') return;
    [...(thread.current?.querySelectorAll('.msg') ?? [])].at(-1)?.scrollIntoView({ block: 'end' });
    // Above the box, which sticks to the bottom of the panel.
    const doc = document.getElementById('doc');
    if (doc && thread.current) doc.scrollTop += Math.max(0, pastEnd(doc, thread.current)) + 8;
  }, [session]);
  // While the person is at the end, the end stays in view as the conversation grows:
  // a message, or the text of an answer as it comes (#931). Scrolled up, it doesn't move.
  const open = session != null && session.status !== 'closed';
  useEffect(() => followEnd(thread.current, open), [open]);
  // The earlier ones come in above: what was being read stays where it was.
  const [loading, setLoading] = useState(false);
  const below = useRef<number | null>(null);
  useLayoutEffect(() => {
    const doc = document.getElementById('doc');
    if (below.current === null || !doc || data?.earlier) return;
    doc.scrollTop = doc.scrollHeight - below.current;
    below.current = null;
  }, [data?.earlier]);
  if (!session) return null;
  const messages = data.messages;
  const prototypes = data.prototypes ?? [];
  const earlier = async () => {
    const doc = document.getElementById('doc');
    below.current = doc ? doc.scrollHeight - doc.scrollTop : null;
    setLoading(true);
    await showEarlier(item.id).finally(() => setLoading(false));
  };

  return (
    <Conversation
      className="conv spec-conv"
      label="Mensajes del spec"
      ref={thread}
      head={
        <h3>
          Spec con ronin <span className="c">{status(session, messages, w.change.ref)}</span>
        </h3>
      }
      composer={
        <Composer
          item={item}
          session={session}
          answering={answering(messages)}
          working={messages.some((m) => m.author === 'ronin' && m.status === 'working')}
          held={session.prState === 'requested' || session.prState === 'opening'}
        />
      }
    >
      <div className="chat-mark">
        <span>
          <b>{session.requestedBy}</b> pidió un spec{session.appName ? ` · aplicación ${session.appName}` : ''} · {when(session.startedAt)}
        </span>
      </div>
      {data.earlier > 0 && (
        <button type="button" className="spec-earlier" disabled={loading} onClick={() => void earlier()}>
          {loading ? 'Cargando…' : data.earlier === 1 ? 'Ver el mensaje anterior' : `Ver ${data.earlier} mensajes anteriores`}
        </button>
      )}
      {messages.map((m, i) => (
        <Fragment key={m.n}>
          {prototypes
            .filter((p) => p.createdAt <= m.createdAt && (i === 0 || p.createdAt > messages[i - 1]!.createdAt))
            .map((p) => (
              <PrototypeCard key={`p${p.n}`} p={p} session={session} />
            ))}
          <Message m={m} session={session} item={item} last={i === lastAnswer(messages)} />
        </Fragment>
      ))}
      {prototypes
        .filter((p) => !messages.length || p.createdAt > messages.at(-1)!.createdAt)
        .map((p) => (
          <PrototypeCard key={`p${p.n}`} p={p} session={session} />
        ))}
      <End session={session} />
    </Conversation>
  );
}

// A prototype asked for in the conversation: its page in HTML (#931), or,
// one made on the app before (#801), its pairs to compare and its draft
// change, or why it didn't come out.
function PrototypeCard({ p, session }: { p: SpecPrototype; session: SpecSession }) {
  const now = useNow();
  // One made on the app (#801) is done with its pairs; the rest, a page or on its way to being one.
  if (p.version > 0 || p.status !== 'done') {
    return (
      <Card
        className={`spec-proto ${p.status}`}
        data-prototype={p.n}
        title={`Prototipo ${p.n}`}
        sub={
          <>
            {p.version > 0 && <span>· v{p.version}</span>}
            <span>
              · lo pidió {p.requestedBy} · {ago(p.createdAt, now)}
            </span>
          </>
        }
      >
        <PrototypePage p={p} session={session} />
      </Card>
    );
  }

  return <AppPrototypeCard p={p} session={session} />;
}

// One made on the app (#801), before #931: its pairs and its draft change.
function AppPrototypeCard({ p, session }: { p: SpecPrototype; session: SpecSession }) {
  const me = useSession();
  const now = useNow();
  const src = (url: string) => evidenceSrc(me.repos, url) ?? url;
  const before = p.shots.filter((s) => s.kind === 'antes');
  const after = p.shots.filter((s) => s.kind === 'despues');
  const pairs: Pair[] = Array.from({ length: Math.max(before.length, after.length) }, (_, i) => ({
    ...(before[i] ? { before: { src: src(before[i]!.url), caption: before[i]!.note ?? '' } } : {}),
    ...(after[i] ? { after: { src: src(after[i]!.url), caption: after[i]!.note ?? '' } } : {}),
  }));

  return (
    <Card
      className={`spec-proto ${p.status}`}
      data-prototype={p.n}
      title={`Prototipo ${p.n}`}
      sub={
        <>
          {p.fromN !== null && <span>· ajusta el {p.fromN}</span>}
          <span>
            · lo pidió {p.requestedBy} · {ago(p.createdAt, now)}
          </span>
        </>
      }
    >
      {p.message && <Md text={p.message} repo={session.repo} />}
      {pairs.length > 0 && <Pairs pairs={pairs} />}
      {p.patchUrl && (
        <a className="link" href={`/api/spec/${encodeURIComponent(session.id)}/prototypes/${p.n}/patch`} target="_blank" rel="noopener">
          Ver el cambio en borrador ↗
        </a>
      )}
    </Card>
  );
}

function End({ session }: { session: SpecSession }) {
  if (session.status !== 'closed') return null;
  const text =
    session.outcome === 'merged'
      ? 'El spec se mergeó: ronin sigue con sus slices en este issue. La conversación queda aquí.'
      : session.outcome === 'failed'
        ? `El spec no se pudo seguir${session.error ? `: ${session.error}` : ''}.`
        : `${session.stoppedBy ?? 'Alguien'} detuvo el spec ${when(session.endedAt ?? session.activeAt)}: el borrador se borró y la conversación queda aquí.`;

  return <div className="spec-closed">{text}</div>;
}

// Keeps the end of the conversation in view while it grows, if it was:
// its last message, just above the box, which sticks to the bottom of the
// panel. One who scrolled up to read stays where they are.
function followEnd(chat: HTMLDivElement | null, open: boolean): (() => void) | undefined {
  const doc = document.getElementById('doc');
  if (!chat || !doc || !open || typeof ResizeObserver === 'undefined') return;

  const past = () => pastEnd(doc, chat);
  let pinned = past() <= 48;
  const onScroll = () => {
    pinned = past() <= 48;
  };
  const grew = new ResizeObserver(() => {
    const by = past();
    if (pinned && by > 0) doc.scrollTop += by + 8;
  });
  doc.addEventListener('scroll', onScroll, { passive: true });
  grew.observe(chat);

  return () => {
    doc.removeEventListener('scroll', onScroll);
    grew.disconnect();
  };
}

// How far the conversation's last message goes past what's in view, above the box.
function pastEnd(doc: HTMLElement, chat: HTMLElement): number {
  const box = chat.parentElement?.querySelector('.chat-composer');
  const last = chat.lastElementChild;
  if (!last) return 0;
  const limit = Math.min(box?.getBoundingClientRect().top ?? Infinity, doc.getBoundingClientRect().bottom);

  return last.getBoundingClientRect().bottom - limit;
}
