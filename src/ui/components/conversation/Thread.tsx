import type { ReactNode, Ref } from 'react';
import { fileSize, type Message } from './types.js';

// A conversation with ronin (#841), like a chat: ronin on the left and the
// people on the right, each with who and when, the text, its files, and
// what the conversation adds under it. The page's CSS styles .chat.

// What each conversation draws its own way.
export interface ThreadParts {
  avatar: (m: Message) => ReactNode;
  when: (at: string) => string;
  // What the bubble says: the text, as the page renders it, or what the
  // conversation puts there instead (the interview's answers). Null: the
  // chat says it has no text.
  text: (m: Message) => ReactNode | null;
  // ronin answering: its steps.
  working: (m: Message) => ReactNode;
  // After when, in words: a person's message not answered yet («en cola»),
  // or who it went to («al equipo»).
  note?: (m: Message) => string | null;
  // Under the message: what it changed, the suggested answers.
  below?: (m: Message) => ReactNode;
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
  const mine = !m.fromAgent && !m.team;
  const note = parts.note?.(m) ?? null;
  const said = m.status === 'working' ? parts.working(m) : parts.text(m);

  // The spaces between who, when and the note are the portal's; the tablero lays them out apart.
  return (
    <div className={`msg${mine ? ' mine' : ''}${m.team ? ' team' : ''}${m.status === 'failed' ? ' failed' : ''}`} data-n={m.id}>
      {parts.avatar(m)}
      <div className="body">
        <div className="who">
          <b>{m.author}</b> <span>{parts.when(m.at)}</span>
          {note && <span> · {note}</span>}
        </div>
        <div className="bubble">{said ?? <span className="m">{m.fromAgent ? 'La respuesta se cortó antes de terminar.' : '(sin texto)'}</span>}</div>
        {m.files && m.files.length > 0 && (
          <div className="att in">
            {m.files.map((f, i) =>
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
        )}
        {parts.below?.(m)}
      </div>
    </div>
  );
}
