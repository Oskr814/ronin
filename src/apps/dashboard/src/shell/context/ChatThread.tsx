import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useKnownItem, useSession, useSnapshot, useWords, type SnapshotItem } from '@apps/dashboard/src/shell/hooks.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { useLiveText } from '@apps/dashboard/src/lib/spec-live.js';
import { chatKey, markRead, showEarlier, type ChatMessageView, type ChatView } from '@apps/dashboard/src/lib/chat/api.js';
import type { ChatActionView } from '@apps/dashboard/src/lib/chat/cards.js';
import { chatLiveKey } from '@apps/dashboard/src/lib/chat/events.js';
import { interleave } from '@apps/dashboard/src/lib/chat/cards.js';
import { asMessage, waitNote } from '@ui/components/conversation/entries.js';
import type { Words } from '@apps/dashboard/src/lib/words.js';
import { Conversation } from '@ui/components/conversation/Conversation.js';
import { MessageView, type ThreadParts } from '@ui/components/conversation/Thread.js';
import { Working } from '@ui/components/conversation/Working.js';
import type { Message } from '@ui/components/conversation/types.js';
import { queryClient } from '../state.js';
import { ActionCard } from './ActionCard.js';
import { BlockNotice } from './BlockNotice.js';
import { ChatBox } from './ChatBox.js';
import { FailedText, PreviewFailed } from './PreviewFailed.js';
import { RefChips } from './RefChips.js';
import { atEnd, followEnd } from './follow.js';
import { SpecComposer, SpecMessages, specGoesOn, type SpecShown } from '@apps/dashboard/src/pages/item/SpecThread.js';

// The conversation in the right column (#1078), in the conversation every
// talk with ronin shares (#964): with nothing written, a title that says
// where it is and the box in the middle; then the messages, the person's
// own on the right, someone else's on the left with their name, ronin's as
// text with its steps folded, and the box fixed at the foot.
export function ChatThread({
  item,
  view,
  shown,
  scroller,
  spec = null,
}: {
  item: string | null;
  view: ChatView;
  shown: boolean;
  scroller: RefObject<HTMLDivElement | null>;
  // The issue's spec (#1086): its messages among the conversation's, and its box while it goes on.
  spec?: SpecShown | null;
}) {
  const me = useSession().me;
  const known = useKnownItem(item ?? '');
  const words = useWords();
  const repos = useSnapshot().repos;
  const repo = known?.repo ?? item?.split('#')[0] ?? repos[0] ?? '';
  const thread = useRef<HTMLDivElement>(null);
  const messages = view.messages;
  const withSpec = spec !== null && known !== undefined;
  const started = messages.length > 0 || withSpec;
  // Opening a conversation, or its first message: at its last message. Then it follows the end, if the person is there.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && started) el.scrollTop = el.scrollHeight;
  }, [scroller, view.id, item, started]);
  useEffect(() => followEnd(scroller.current, thread.current), [scroller, view.id, started]);
  useReadMark(item, view, readUpTo(messages), shown, scroller, thread);
  // The earlier ones come in above: what was being read stays where it was.
  const [loading, setLoading] = useState(false);
  const below = useRef<number | null>(null);
  const first = messages[0]?.n;
  useLayoutEffect(() => {
    const el = scroller.current;
    if (below.current === null || !el) return;

    el.scrollTop = el.scrollHeight - below.current;
    below.current = null;
  }, [first, scroller]);
  // While the spec goes on, the box writes to it.
  const box = known && specGoesOn(spec) ? <SpecComposer item={known} spec={spec} /> : <ChatBox item={item} view={view} />;
  // Blocked, ronin starts it saying so (#1085).
  if (!started && view.blocked)
    return (
      <Conversation className="ctx-conv" label="Mensajes con ronin" ref={thread} composer={box}>
        <BlockNotice block={view.blocked} />
      </Conversation>
    );
  if (!started)
    return (
      <Conversation
        className="ctx-conv"
        label="Mensajes con ronin"
        start={{ title: item ? `¿Qué hacemos con ${refOf(item, known, words(repo))}?` : '¿En qué trabajamos?' }}
        composer={box}
      />
    );

  const earlier = async () => {
    const el = scroller.current;
    below.current = el ? el.scrollHeight - el.scrollTop : null;
    setLoading(true);
    await showEarlier(item).finally(() => setLoading(false));
  };
  const refs = new Map(messages.map((m) => [m.id, m.refs ?? []]));
  // A preview that didn't come up (#1082): its log and Volver a intentar under it.
  const failed = new Map(messages.flatMap((m) => (m.preview ? [[m.id, m.preview] as const] : [])));
  const parts: ThreadParts = {
    when,
    above: (m) => <RefChips refs={refs.get(m.id) ?? []} item={item} />,
    text: (m) => {
      const preview = failed.get(m.id);
      if (preview) return <FailedText text={m.text} preview={preview} />;

      return m.text ? <Md text={m.text} repo={repo} /> : null;
    },
    below: (m) => {
      const preview = failed.get(m.id);

      return preview && view.id ? <PreviewFailed preview={preview} item={item} conversation={view.id} n={Number(m.id)} /> : null;
    },
    working: (m) => <Answer m={m} conversation={view.id} repo={repo} />,
    note: waitNote,
  };
  // What ronin asked for in the spec (#1086) goes among the spec's messages, after the answer that asked.
  const ofSpec = (card: ChatActionView) => withSpec && card.spec?.session === spec?.session.id;
  const cards = view.actions ?? [];
  const listed = interleave(
    messages,
    cards.filter((card) => !ofSpec(card)),
    view.blocked ?? null,
  );
  const entries = withSpec && spec ? withSpecAt(listed, spec.session.startedAt, (e) => (e.kind === 'message' ? e.m.at : null)) : listed;
  const afterAnswer = (n: number) =>
    cards
      .filter((card) => ofSpec(card) && card.spec?.after === n)
      .map((card) => <ActionCard key={`card-${card.id}`} card={card} item={item} me={me} repo={repo} />);

  return (
    <Conversation className="ctx-conv" label="Mensajes con ronin" ref={thread} composer={box}>
      {view.more && (
        <button type="button" className="spec-earlier" disabled={loading} onClick={() => void earlier()}>
          {loading ? 'Cargando…' : 'Ver mensajes anteriores'}
        </button>
      )}
      {entries.map((entry) =>
        entry.kind === 'spec' ? (
          <SpecMessages key="spec" item={known!} spec={spec!} below={afterAnswer} />
        ) : entry.kind === 'message' ? (
          <MessageView key={entry.m.id} m={asMessage(entry.m, me)} parts={parts} />
        ) : entry.kind === 'card' ? (
          <ActionCard key={`card-${entry.card.id}`} card={entry.card} item={item} me={me} repo={repo} />
        ) : (
          <BlockNotice key="blocked" block={entry.block} />
        ),
      )}
    </Conversation>
  );
}

// The spec's messages where it started (#1086): after what was said before it was asked for.
function withSpecAt<E>(entries: E[], startedAt: string, sentAt: (e: E) => string | null): Array<E | { kind: 'spec' }> {
  const at = entries.findIndex((e) => (sentAt(e) ?? '') >= startedAt);
  const i = at < 0 ? entries.length : at;

  return [...entries.slice(0, i), { kind: 'spec' }, ...entries.slice(i)];
}

// «#14», «!14», «ENG-12»: the item as its integration names it.
function refOf(id: string, known: SnapshotItem | undefined, w: Words): string {
  if (known?.kind === 'pr') return w.change.ref(known.number ?? '');
  if (known?.kind === 'issue') return known.number !== undefined ? w.issue.ref(known.number) : (known.key ?? '');

  return id.includes('#') ? `#${id.split('#').at(-1)}` : (id.split('/').at(-1) ?? id);
}

// ronin answering: its text as it comes, and what it's doing under it.
function Answer({ m, conversation, repo }: { m: Message; conversation: string | null; repo: string }) {
  const text = useLiveText(chatLiveKey(conversation ?? ''), Number(m.id), m.text);

  return (
    <>
      {text && <Md text={text} repo={repo} />}
      <Working steps={m.steps ?? []} since={m.at} />
    </>
  );
}

// How far the person can have read: up to an answer still being written,
// which is new when it ends, as the server counts it (markRead). Counting
// it, the conversation would be read up to it before it ends, and its end
// would never be marked.
function readUpTo(messages: ChatMessageView[]): number {
  let last = 0;
  for (const m of messages) {
    if (m.n <= 0) continue;
    if (m.fromAgent && m.status === 'working') break;

    last = m.n;
  }

  return last;
}

// Seeing the last message, the server learns how far the person read: once per new message.
function useReadMark(
  item: string | null,
  view: ChatView,
  lastN: number,
  shown: boolean,
  scroller: RefObject<HTMLDivElement | null>,
  thread: RefObject<HTMLDivElement | null>,
) {
  const sent = useRef(new Map<string, number>());
  useEffect(() => {
    const id = view.id;
    const el = scroller.current;
    if (!id || !lastN || !el) return;
    // What was read before it opened isn't news.
    if (!sent.current.has(id) && !view.unread) sent.current.set(id, lastN);

    const check = () => {
      if (!shown || (sent.current.get(id) ?? 0) >= lastN || !thread.current || !atEnd(el, thread.current)) return;

      sent.current.set(id, lastN);
      queryClient.setQueryData<ChatView>(chatKey(item), (c) => (c && c.id === id ? { ...c, unread: false } : c));
      markRead(id, lastN).catch(() => sent.current.delete(id));
    };
    check();
    el.addEventListener('scroll', check, { passive: true });

    return () => el.removeEventListener('scroll', check);
  }, [item, view.id, view.unread, lastN, shown, scroller, thread]);
}
