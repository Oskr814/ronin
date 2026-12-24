import type { ReactNode, Ref } from 'react';
import { Answer } from './How.js';
import { fileSize, type Message } from './types.js';

// A conversation with ronin (#841), in the style of a web agent (#964):
// ronin's answers without bubble or avatar, as text, with how it got there
// folded over them; a person's message in a bubble on the right; someone
// of the team writing to the person who asked, in a bubble on the left with
// their name. The page's CSS styles .chat.

// What each conversation draws its own way.
export interface ThreadParts {
  when: (at: string) => string;
  // What the message says: the text, as the page renders it, or what the
  // conversation puts there instead (the interview's answers). Null: the
  // chat says it has no text.
  text: (m: Message) => ReactNode | null;
  // ronin's text as it comes, while it answers; without it, the message's. A hook.
  useLive?: (m: Message) => string;
  // What it's doing between steps, in this conversation's words.
  phrases?: string[];
  // After when, in words: a person's message not answered yet («en cola»),
  // or who it went to («al equipo»).
  note?: (m: Message) => string | null;
  // On that same line: what the person can do with it (Editar).
  action?: (m: Message) => ReactNode;
  // Under the message: what it changed, the suggested answers, a card.
  below?: (m: Message) => ReactNode;
  // Above a person's bubble: what the message points at (the chat's comments and lines).
  above?: (m: Message) => ReactNode;
}

// The conversation's messages, and whatever goes between them (a prototype, a mark).
export function Thread({ label, children, ref }: { label: string; children: ReactNode; ref?: Ref<HTMLDivElement> }) {
  return (
    <div className="chat" aria-label={label} ref={ref}>
      {children}
    </div>
  );
}

export function MessageView({ m, parts }: { m: Message; parts: ThreadParts }) {
  if (m.status === 'notice') return <div className="chat-mark note">{m.text}</div>;

  const ronin = m.fromAgent && !m.team;
  const mine = !m.fromAgent && !m.team;
  const note = m.note ?? parts.note?.(m) ?? null;
  // Who and when: a person's under their bubble, the team's above it; ronin's answer says neither.
  const who = !ronin && (
    <div className="who">
      <b>{m.author}</b> <span>{parts.when(m.at)}</span>
      {note && <span> · {note}</span>}
      {mine && parts.action?.(m)}
    </div>
  );

  return (
    <div className={`msg${ronin ? ' ai' : ''}${mine ? ' mine' : ''}${m.team ? ' team' : ''}${m.status === 'failed' ? ' failed' : ''}`} data-n={m.id}>
      <div className="body">
        {m.team && who}
        {!ronin && parts.above?.(m)}
        {ronin ? <Ronin m={m} parts={parts} /> : <div className="bubble">{parts.text(m) ?? <Empty m={m} />}</div>}
        {ronin && note && <div className="who">{note}</div>}
        {m.files && m.files.length > 0 && <Files files={m.files} />}
        {mine && who}
        {parts.below?.(m)}
      </div>
    </div>
  );
}

function Empty({ m }: { m: Message }) {
  return <span className="m">{m.fromAgent ? 'La respuesta se cortó antes de terminar.' : '(sin texto)'}</span>;
}

// What ronin says: how it got there is the same in every conversation (How.tsx).
function Ronin({ m, parts }: { m: Message; parts: ThreadParts }) {
  const useLive = parts.useLive ?? kept;
  const live = useLive(m);

  return <Answer m={m} live={live} phrases={parts.phrases} text={(text) => parts.text({ ...m, text }) ?? <Empty m={m} />} />;
}

const kept = (m: Message) => m.text;

function Files({ files }: { files: NonNullable<Message['files']> }) {
  return (
    <div className="att in">
      {files.map((f, i) =>
        f.href ? (
          <a key={i} className="att-f" href={f.href} target="_blank" rel="noopener">
            <span className="n">{f.name}</span>
            {f.size !== undefined && <span className="z">{fileSize(f.size)}</span>}
          </a>
        ) : (
          <span key={i} className="att-f">
            <span className="n">{f.name}</span>
            {f.size !== undefined && <span className="z">{fileSize(f.size)}</span>}
          </span>
        ),
      )}
    </div>
  );
}
