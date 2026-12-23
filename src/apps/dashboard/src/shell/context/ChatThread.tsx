import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useKnownItem, useSession, useShell, useSnapshot, useWords } from '@apps/dashboard/src/shell/hooks.js';
import type { ChatPartRead } from '@apps/api/dashboard/chat/types.js';
import { sayInChat, showEarlier, type ChatBlockView, type ChatView } from '@apps/dashboard/src/lib/chat/api.js';
import type { ChatActionView } from '@apps/dashboard/src/lib/chat/cards.js';
import { interleave } from '@apps/dashboard/src/lib/chat/cards.js';
import { Conversation } from '@ui/components/conversation/Conversation.js';
import { ActionCard } from './ActionCard.js';
import { BlockNotice } from './BlockNotice.js';
import { ChatBox } from './ChatBox.js';
import { ChatParts } from './ChatParts.js';
import { drawing } from './entries.js';
import { followEnd, useKeepPlace } from '@ui/components/conversation/follow.js';
import { useReadMark } from './read-mark.js';
import { ToCurrent } from './ToCurrent.js';
import { ChatOrigin, useChatOrigin } from './ChatOrigin.js';
import { partHere, refOf } from './Where.js';
import { AnalyzeSeed, Analyzing, NewCommits, ReviewFirst, useChatFindings } from './Findings.js';
import { aroundSpec } from './spec-place.js';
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
  spec: asked = null,
}: {
  item: string | null;
  view: ChatView;
  shown: boolean;
  scroller: RefObject<HTMLDivElement | null>;
  // The issue's spec (#1086): its messages among the conversation's, and its box while it goes on.
  spec?: SpecShown | null;
}) {
  const me = useSession().me;
  const shell = useShell();
  const known = useKnownItem(item ?? '');
  const words = useWords();
  const repos = useSnapshot().repos;
  const repo = known?.repo ?? item?.split('#')[0] ?? repos[0] ?? '';
  const thread = useRef<HTMLDivElement>(null);
  const messages = view.messages;
  // With its parts (#1209), what was said in the spec is folded; while it's still being talked over, it isn't.
  const spec = view.thread && !specGoesOn(asked) ? null : asked;
  const withSpec = spec !== null && known !== undefined;
  const started = messages.length > 0 || withSpec || view.thread !== undefined;
  // Opening a conversation, or its first message: at its last message. Then it follows the end, if the person is there.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && started) el.scrollTop = el.scrollHeight;
  }, [scroller, view.id, item, started]);
  useEffect(() => followEnd(scroller.current, thread.current), [scroller, view.id, started]);
  useReadMark(item, view, shown, scroller, thread);
  // The earlier ones come in above, the conversation's or the spec's: what was being read stays where it was.
  const [loading, setLoading] = useState(false);
  const keep = useKeepPlace(scroller, messages[0]?.id);
  const keepSpec = useKeepPlace(scroller, spec?.messages[0]?.n);
  // While the spec goes on, the box writes to it.
  const box = known && specGoesOn(spec) ? <SpecComposer item={known} spec={spec} /> : <ChatBox item={item} view={view} />;
  // A PR's findings (#1149): how each one is now, on its chip, and Analizar while there's none.
  const fx = useChatFindings(item, known?.kind === 'pr', view);
  const analyze = (text: string) => {
    if (item) sayInChat(item, me, view.session.mode, text).catch((e: unknown) => shell.toast(`No se pudo enviar: ${(e as Error).message}`));
  };
  const seed = fx.seed ? <AnalyzeSeed w={words(repo)} onAsk={analyze} /> : null;
  const newCommits = fx.unanalyzed ? <NewCommits unanalyzed={fx.unanalyzed} onAsk={analyze} /> : null;
  // What's coming on ronin's own PR: its review, or the analysis it asked for itself (#1220).
  const coming = fx.reviewing ? <ReviewFirst /> : fx.analyzing ? <Analyzing row={fx.analyzing} /> : null;
  // The person's conversation it was created from (#1146), first: only a line that leads there.
  const from = useChatOrigin(item);
  const origin = from && <ChatOrigin origin={from} />;
  // Blocked, ronin starts it saying so (#1085).
  if (!started && view.blocked)
    return (
      <Conversation className="ctx-conv" label="Mensajes con ronin" ref={thread} composer={box}>
        {origin}
        <BlockNotice block={view.blocked} />
      </Conversation>
    );
  if (!started)
    return (
      <Conversation
        className="ctx-conv"
        label="Mensajes con ronin"
        start={{
          title: item ? `¿Qué hacemos con ${refOf(item, known, words(repo))}?` : '¿En qué trabajamos?',
          ...(origin ? { mark: origin } : {}),
          ...(coming || seed || newCommits ? { suggestions: coming ?? seed ?? newCommits } : {}),
        }}
        composer={box}
      />
    );

  const earlier = async () => {
    keep();
    setLoading(true);
    await showEarlier(item).finally(() => setLoading(false));
  };
  const draw = drawing({ item, view, messages, me, repo, fx });
  // What ronin asked for in the spec (#1086) goes among the spec's messages, after the answer that asked.
  const ofSpec = (card: ChatActionView) => withSpec && card.spec?.session === spec?.session.id;
  const cards = view.actions ?? [];
  const listed = interleave(
    messages,
    cards.filter((card) => !ofSpec(card)),
    view.blocked ?? null,
  );
  const placed = withSpec && spec ? aroundSpec(listed, spec.session) : null;
  const afterAnswer = (n: number) =>
    cards
      .filter((card) => ofSpec(card) && card.spec?.after === n)
      .map((card) => <ActionCard key={`card-${card.id}`} card={card} item={item} me={me} repo={repo} />);
  const here = view.thread && partHere(view.thread);
  const unfolded = (read: ChatPartRead) =>
    interleave(read.messages, read.actions, null as ChatBlockView | null).map(drawing({ item, view, messages: read.messages, me, repo, fx }));

  return (
    <Conversation className="ctx-conv" label="Mensajes con ronin" ref={thread} composer={box}>
      {origin}
      {view.thread && item && <ChatParts item={item} thread={view.thread} repo={repo} draw={unfolded} />}
      {view.thread && <ToCurrent thread={view.thread} />}
      {view.more && (
        <button type="button" className="spec-earlier" disabled={loading} onClick={() => void earlier()}>
          {loading ? 'Cargando…' : 'Ver mensajes anteriores'}
        </button>
      )}
      {/* Where the page's part starts: not in the middle of what came before. */}
      {here && !here.closed && !view.more && (
        <div className="chat-mark now">
          <b>
            {here.name} de {view.thread!.total} · {here.title}
          </b>
        </div>
      )}
      {(placed?.before ?? listed).map(draw)}
      {placed && (
        <SpecMessages
          item={known!}
          spec={spec!}
          among={placed.among.map(({ at, entries }) => ({ at, node: entries.map(draw) }))}
          below={afterAnswer}
          beforeEarlier={keepSpec}
        />
      )}
      {placed && placed.after.map(draw)}
      {coming}
      {newCommits}
      {seed && <div className="spec-chips cv-seeds hz-seeds">{seed}</div>}
    </Conversation>
  );
}
