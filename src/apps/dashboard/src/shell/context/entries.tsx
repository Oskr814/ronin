import type { ReactNode } from 'react';
import type { ChatThreadView } from '@apps/api/dashboard/chat/types.js';
import type { ChatBlockView, ChatMessageView, ChatView } from '@apps/dashboard/src/lib/chat/api.js';
import type { ChatActionView } from '@apps/dashboard/src/lib/chat/cards.js';
import { chatLiveKey } from '@apps/dashboard/src/lib/chat/events.js';
import { when } from '@apps/dashboard/src/lib/format.js';
import { Md } from '@apps/dashboard/src/lib/markdown.js';
import { useLiveText } from '@apps/dashboard/src/lib/spec-live.js';
import { asMessage, waitNote, type ThreadEntry } from '@ui/components/conversation/entries.js';
import { MessageView, type ThreadParts } from '@ui/components/conversation/Thread.js';
import type { Message } from '@ui/components/conversation/types.js';
import { Working } from '@ui/components/conversation/Working.js';
import { ActionCard } from './ActionCard.js';
import { BlockNotice } from './BlockNotice.js';
import { AnswerMarks, findingState, FindingsLeft, type useChatFindings } from './Findings.js';
import { FailedText, PreviewFailed } from './PreviewFailed.js';
import { RefChips } from './RefChips.js';
import { PartIcon } from './Where.js';

// How each thing of the chat is drawn: a message with what it points at and
// what it carries, a card of ronin's, the block of the work. The same for the
// ones of a part that closed, unfolded (ChatParts.tsx).

export type Entry = ThreadEntry<ChatMessageView, ChatActionView, ChatBlockView>;

export function drawing({
  item,
  view,
  messages,
  me,
  repo,
  fx,
  folded = false,
}: {
  item: string | null;
  view: ChatView;
  messages: ChatMessageView[];
  me: string;
  repo: string;
  fx: ReturnType<typeof useChatFindings>;
  folded?: boolean;
}): (entry: Entry) => ReactNode {
  const { thread } = view;
  const by = new Map(messages.map((m) => [m.id, m]));
  const conversationOf = (m: Message) => by.get(m.id)?.conversation ?? view.id;
  // What a message of another part points at is on that part's page.
  const itemOf = (m: Message) => {
    const part = by.get(m.id)?.part;

    return !thread || part === undefined || part === thread.here ? item : (thread.parts.find((p) => p.key === part)?.page ?? item);
  };

  const parts: ThreadParts = {
    when,
    above: (m) => (
      <>
        {thread && !folded && !m.fromAgent && <FromPart thread={thread} part={by.get(m.id)?.part} repo={repo} />}
        <RefChips refs={by.get(m.id)?.refs ?? []} item={itemOf(m)} findingState={(id) => findingState(fx.findings.get(id))} />
      </>
    ),
    text: (m) => {
      const { preview, findings, marks } = by.get(m.id) ?? {};
      // A preview that didn't come up (#1082): its log and Volver a intentar under it.
      if (preview) return <FailedText text={m.text} preview={preview} />;

      const text = m.text ? <Md text={m.text} repo={repo} /> : null;
      // An analysis asked here ended (#1149): how many findings it left, a chip to each.
      if (findings) return <FindingsLeft data={findings} item={itemOf(m)} text={text} />;

      // An answer that marked the code (#1149, part 5).
      return marks ? (
        <AnswerMarks item={itemOf(m)} conversation={conversationOf(m)} answerTo={marks.answerTo} marks={marks.marks} active={fx.answer} text={text} />
      ) : (
        text
      );
    },
    below: (m) => {
      const said = by.get(m.id);
      const conversation = conversationOf(m);

      return said?.preview && conversation ? <PreviewFailed preview={said.preview} item={item} conversation={conversation} n={said.n} /> : null;
    },
    working: (m) => <Answer m={m} n={by.get(m.id)?.n ?? 0} conversation={conversationOf(m)} repo={repo} />,
    note: waitNote,
  };

  return function draw(entry) {
    if (entry.kind === 'message') return <MessageView key={entry.m.id} m={asMessage(entry.m, me)} parts={parts} />;
    if (entry.kind === 'card') return <ActionCard key={`card-${entry.card.id}`} card={entry.card} item={item} me={me} repo={repo} />;

    return <BlockNotice key="blocked" block={entry.block} />;
  };
}

// Written from a page that isn't the part's in progress: which one.
function FromPart({ thread, part: key, repo }: { thread: ChatThreadView; part: string | undefined; repo: string }) {
  const part = thread.parts.find((p) => p.key === key);
  if (!part || key === thread.current) return null;

  return (
    <div className="refs">
      <span className="ref at" title="La página desde la que se escribió">
        <PartIcon part={part} repo={repo} />
        <span>
          {part.name} · {part.says}
        </span>
      </span>
    </div>
  );
}

// ronin answering: its text as it comes, and what it's doing under it.
function Answer({ m, n, conversation, repo }: { m: Message; n: number; conversation: string | null; repo: string }) {
  const text = useLiveText(chatLiveKey(conversation ?? ''), n, m.text);

  return (
    <>
      {text && <Md text={text} repo={repo} />}
      <Working steps={m.steps ?? []} since={m.at} />
    </>
  );
}
