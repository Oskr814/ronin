import type { ReactNode, Ref } from 'react';
import { fileSize, type Message } from './types.js';

// A conversation with ronin (#841), like a chat: ronin on the left and the
// people on the right, each with who and when, the text, its files, and
// what the conversation adds under it. The page's CSS styles .chat.

// What each conversation draws its own way.
export interface ThreadParts {
  avatar: (m: Message) => ReactNode;
  when: (at: string) => string;
  // The text, as the page renders Markdown.
  text: (m: Message) => ReactNode;
  // ronin answering: its steps.
  working: (m: Message) => ReactNode;
  // A person's message not answered yet, in words: «en cola».
  pending?: (m: Message) => string | null;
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
  const mine = !m.fromAgent;
  const pending = mine ? (parts.pending?.(m) ?? null) : null;

  return (
    <div className={`msg${mine ? ' mine' : ''}${m.status === 'failed' ? ' failed' : ''}`} data-n={m.id}>
      {parts.avatar(m)}
      <div className="body">
        <div className="who">
          <b>{m.author}</b>
          <span>{parts.when(m.at)}</span>
          {pending && <span>· {pending}</span>}
        </div>
        <div className="bubble">
          {m.status === 'working' ? (
            parts.working(m)
          ) : m.text ? (
            parts.text(m)
          ) : (
            <span className="m">{mine ? '(sin texto)' : 'La respuesta se cortó antes de terminar.'}</span>
          )}
        </div>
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
